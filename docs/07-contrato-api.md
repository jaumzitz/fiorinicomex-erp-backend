# Contrato da API REST (proposta)

> **2026-12-21:** hospedagem em VPS
> ([08-implantacao-vps.md](08-implantacao-vps.md)).

Status: a autenticação (2.1) foi implementada na Etapa 2 e as rotas `/interno`
(2.2 a 2.6) na Etapa 3 (2026-12-23). **O que difere da proposta original está na
seção 2.7 e vale sobre o texto acima dela.** Portal e link por PI (seções 3 e 4)
seguem como proposta. O front ainda roda sobre Contexts mockados. Este documento é o que o lote 2 (migrar os Contexts para
a API) e o back-end vão seguir, depois de revisado.

Fontes: [03-modelo-dominio.md](03-modelo-dominio.md) / `src/types/domain.ts`
(modelo), [04-schema-banco.md](04-schema-banco.md) (tabelas e views do
portal), [06-seguranca.md](06-seguranca.md) (regras de acesso),
[08-implantacao-vps.md](08-implantacao-vps.md) (infra). O cliente HTTP do
front é `src/lib/api/cliente.ts`.

Itens marcados **[DECISÃO]** são escolhas minhas, sem respaldo nos outros
documentos, para o usuário aprovar ou trocar. Itens **[DOMÍNIO]** precisam de
mudança em `domain.ts` (via `especialista-banco`).

## 1. Convenções gerais

- **Formato**: JSON UTF-8. Campos em `camelCase` e em português, com os
  mesmos nomes de `domain.ts` (o front não precisa de camada de tradução).
  Datas `YYYY-MM-DD`; instantes (`criadoEm` de comentário, `atualizadoEm`)
  em ISO 8601 UTC. O banco usa `snake_case`; a conversão é do back-end.
- **Três famílias de rota**, cada uma com sua verificação
  (docs/06, seção 3). Um token de uma família nunca vale em outra:
  - `/interno/*`: sessão de conta **interna** (papéis `admin` e `desenvolvedor`).
  - `/portal/*`: sessão de conta do **portal** (cliente).
  - `/link/*`: rota do **link por PI** (JWT do link, depois sessão do OTP).
- **Versionamento** **[DECISÃO]**: sem `/v1` no caminho. Front e API são
  publicados juntos por uma pessoa só; mudanças são aditivas e uma quebra
  vira `/interno/v2/...` quando precisar. Evita um prefixo que ninguém usa.
- **Prefixo**: todas as rotas ficam sob `/api`, na mesma origem do front; os
  caminhos deste documento são relativos a ele.
- **Autenticação**: sessão no banco em cookie `__Host-`, `httpOnly`, `Secure`,
  `SameSite`, enviado pelo navegador. Nenhum token acessível ao JavaScript.
  Escritas verificam o header `Origin`. Só `/link/*` usa
  `Authorization: Bearer`.
- **Papel e empresa vêm da sessão e do banco, nunca do corpo ou da query.** O
  cliente do portal não envia `clienteId`; o servidor o resolve por
  `portal_usuarios` (`auth_id` → `empresa_id`).
- **Servidor gera** `id` (uuid), `numero` do PI (`PI-{n}` por sequence: pode haver saltos, nunca repete),
  `criadoEm`, `atualizadoEm`, `atualizadoPor`, `link_token_version`. Se vierem
  no corpo, são **ignorados** (o front para de usar `crypto.randomUUID()` e
  `proximoNumero()`; passa a usar o que a resposta devolve).
- **Escrita com lista explícita de campos** (anti mass assignment). Cada
  recurso abaixo lista os campos aceitos; qualquer outro é descartado ou
  rejeitado (`422`, ver a política abaixo). `ativo` nunca vem no corpo: muda
  por ação dedicada (`/inativar`, `/reativar`).
- **Campo desconhecido no corpo** **[DECISÃO]**: rejeitar com `422` (modo
  `strict` do schema) em vez de ignorar em silêncio. Pega erro de digitação do
  front cedo. Exceção: os campos "servidor gera" acima, que o front pode
  reenviar ao devolver um objeto inteiro; esses são descartados.
- **Validação**: schema (ex.: Zod) em toda rota: tipos, tamanhos, enums de
  `domain.ts`, formato de data, CNPJ com dígitos verificadores. SQL sempre
  parametrizado.
- **Consistência de edição** **[DECISÃO]**: `PATCH` de processo aceita
  `atualizadoEm` opcional como "versão esperada". Se divergir do banco,
  `409 conflito_versao`. Protege contra duas abas/sessões (admin e
  desenvolvedor) sobrescrevendo uma à outra. Opcional no primeiro corte.
- **Idempotência** **[DECISÃO]**: `POST` de criação aceita `Idempotency-Key`
  (uuid do cliente), guardada 24 h; repetição devolve a resposta original.
  Evita PI duplicado por duplo clique ou reenvio, já que o cliente não faz
  retry automático de escrita. Opcional no primeiro corte.
- **Exclusão**: soft delete (`ativo`) para empresas, contatos, comentários,
  usuários e catálogo de tributos, exclusão real para produtos, anexos e
  itens de tributo (regra do projeto, `CLAUDE.md`). Ver "`DELETE` vs
  inativar" em cada recurso.
- **Cache**: toda resposta com `Cache-Control: no-store`.
- **Auditoria** (docs/06, seção 7): escritas sensíveis gravam em `auditoria`
  (quem, grupo, ação, antes/depois). Marcadas com **[AUD]** abaixo.
- **Throttling**: por rota na API, bem mais baixo em `/link/*`.

### 1.1 Erros

Corpo único, nunca com stack trace nem detalhe interno:

```json
{
  "codigo": "validacao",
  "mensagem": "Descrição técnica curta (vai para log, não para a tela)",
  "campos": [{ "campo": "cnpj", "motivo": "invalido" }]
}
```

`campos` só aparece em validação e traz **nome do campo e motivo, nunca o valor
enviado** (pode ser dado pessoal). O cliente do front mostra uma mensagem
genérica por status e guarda `mensagem` só para log (`ErroApi.detalhe`).

| Status | `codigo` | Quando |
|---|---|---|
| 400 | `requisicao_invalida` | JSON malformado, parâmetro de rota inválido |
| 401 | `nao_autenticado` | Sessão ou token ausente, inválido ou expirado. **No front, 401 em rota interna encerra a sessão** |
| 403 | `proibido` | Autenticado, mas o papel não permite (só `/interno`) |
| 404 | `nao_encontrado` | Não existe. **No portal e no link, também quando é de outra empresa** |
| 409 | `conflito`, `conflito_versao`, `transicao_invalida`, `cnpj_duplicado`, ... | Estado atual não permite a operação |
| 413 | `muito_grande` | Corpo ou arquivo acima do limite |
| 422 | `validacao` | Schema ou regra de domínio violados (`campos`) |
| 429 | `limite_excedido` | Throttling ou limite do OTP (`Retry-After`) |
| 500 | `erro_interno` | Qualquer falha inesperada (mensagem genérica) |

## 2. Rotas internas (`/interno/*`)

Quem pode chamar: **`admin` e `desenvolvedor`** em tudo (docs/06, seção 1.1:
o desenvolvedor acessa produção, compensado por MFA e auditoria com o
grupo registrado). Os poucos pontos em que proponho distinguir os papéis
estão marcados **[DECISÃO]**.

### 2.1 Autenticação e sessão

| Método e rota | Resposta | Notas |
|---|---|---|
| `GET /interno/eu` | `Usuario` da sessão | Usado pelo front para montar `usuario`/`papel` ao restaurar a sessão e logo depois do segundo fator. Resolve por `auth_id`; `ativo = false` responde `401` (a API checa a cada request). |

As rotas abaixo são do **Better Auth** 1.7.31 (plugin `twoFactor`), **conferidas
na versão instalada e cobertas por testes** (Etapa 2). Só estas existem; o
resto de `/api/auth/*` responde `404` (sem `sign-up`, `update-user`,
`two-factor/disable`...). Todo corpo é validado (`strict`): campo a mais,
inclusive `trustDevice`, dá `422 validacao`. Toda escrita exige `Origin`
conhecido (`403 origem_invalida`).

| Passo | Rota | Corpo | Resposta |
|---|---|---|---|
| E-mail e senha | `POST /auth/sign-in/email` | `{ email, password }` | Com TOTP: `200 { twoFactorRedirect: true, twoFactorMethods }` e cookie de desafio (10 min), sem sessão. Sem TOTP (primeiro acesso): `200 { redirect: false, user: { twoFactorEnabled: false, ... } }` e sessão parcial. Nunca traz `token` no corpo. |
| Cadastrar TOTP | `POST /auth/two-factor/enable` | `{ password }` | `{ method: "totp", totpURI, backupCodes }` (só com sessão) |
| Código TOTP (login e confirmação do cadastro) | `POST /auth/two-factor/verify-totp` | `{ code }` | `200 { user }` e a sessão plena (cookie) |
| Código de recuperação | `POST /auth/two-factor/verify-backup-code` | `{ code }` | idem; uso único |
| Sair | `POST /auth/sign-out` | `{}` | `200 { success: true }`; apaga a sessão no banco |
| Pedir redefinição | `POST /auth/request-password-reset` | `{ email, redirectTo }` | `200` igual exista a conta ou não; `redirectTo` precisa ser origem permitida |
| Definir senha (recuperação e convite) | `POST /auth/reset-password` | `{ token, newPassword }` | `200 { status: true }`; uso único; revoga as sessões |
| Link do e-mail | `GET /auth/reset-password/{token}?callbackURL=...` | | `302` para `redirectTo?token=...` (ou `?error=INVALID_TOKEN`) |

Erros das rotas `/auth/*` vêm do Better Auth como `{ message, code }` (ex.:
`INVALID_EMAIL_OR_PASSWORD` 401, `INVALID_CODE` 401,
`INVALID_TWO_FACTOR_COOKIE` 401, `TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE` 400,
`PASSWORD_TOO_SHORT` 400, `INVALID_TOKEN` 400). Exceções no nosso formato
`{ codigo, mensagem }`: `422 validacao`, `403 origem_invalida`,
`403 totp_pendente` e `429 limite_excedido` (com `Retry-After`).

Etapa do segundo fator vencida: `401 INVALID_TWO_FACTOR_COOKIE`; o front volta
à senha.

**Cookies:** `__Host-netuno.session_token` (e `__Host-netuno.two_factor` durante
o desafio): `HttpOnly; Secure; SameSite=Strict; Path=/`, sem `Domain`. Sessão de
7 dias renovada por uso, com teto absoluto de 30 dias.

**Limites (Etapa 2):** por IP no Better Auth (login 5/min, TOTP e código de
recuperação 6/min, recuperação de senha 5 por 10 min), mais bloqueio
progressivo por conta no login (5 falhas: 1 min, dobrando até 60 min) e
bloqueio do TOTP por conta (10 erros: 15 min). Em memória: valem para uma
instância e zeram ao reiniciar.

**O que a API precisa garantir** (o front não é barreira):

- **TOTP obrigatório**: sessão sem segundo fator não passa em nenhuma rota de
  `/interno/*`, inclusive `/interno/eu` (`403 totp_pendente`). Ela só serve para
  cadastrar o TOTP e sair. Sem "confiar neste dispositivo".
- Auto-cadastro desligado.
- Senha errada, e-mail desconhecido e usuário inativo respondem igual (`401`).
- Senha de 12 a 128 caracteres; limite de tentativas em login, códigos e
  recuperação (`429`).
- Redefinir a senha apaga as sessões abertas do usuário.
- A resposta do login não deve expor o token da sessão no corpo.
- Links de e-mail apontam para `/redefinir-senha?token=...` (convite:
  `&convite=1`, com validade própria, mais longa). Link recusado antes de
  chegar ao front: `?error=...`. **O log de acesso do Caddy não pode gravar o
  parâmetro `token`.**

### 2.2 Processos (`ProcessoImportacao`)

O detalhe devolve a entidade completa; a lista devolve um **resumo**.
**[DECISÃO]** `ProcessoResumo` = `ProcessoImportacao` sem `comentarios` e
`anexos` (o drawer busca o detalhe ao abrir). Mantém a lista leve; BI e
Boas-vindas só usam campos do resumo.

| Método e rota | Corpo | Resposta | Notas |
|---|---|---|---|
| `GET /interno/processos` | query: `status`, `clienteId`, `busca`, `limite` (padrão 100, máx. 200), `cursor` | `{ itens: ProcessoResumo[], proximoCursor?: string }` | `busca` aceita número com ou sem hífen (`PI-123`, `pi123`, `123`), mesma regra de `normalizarNumeroPi()`. Ordenação fixa: `criadoEm` desc, `id`. |
| `GET /interno/processos/{id}` | | `ProcessoImportacao` | `404` se não existe. |
| `POST /interno/processos` | `{ clienteId, modal }` | `201` + `ProcessoImportacao` | O servidor gera `id`, `numero` (`PI-{n}` por sequence), `status: "aberto"`, datas. `clienteId` precisa ser empresa **ativa** com relacionamento `cliente`, senão `422`. **[AUD]** |
| `PATCH /interno/processos/{id}` | Parcial, campos abaixo | `ProcessoImportacao` | Ver lista aceita. `atualizadoEm` opcional (versão esperada). **[AUD]** quando mexe em datas de numerário e `numeroDi`. |
| `POST /interno/processos/{id}/status` | `{ status }` | `ProcessoImportacao` | Transição de estágio. **[DECISÃO]** fica fora do `PATCH` por ser o evento mais auditado e o ponto onde regras de "campo obrigatório por status" vão morar. Hoje aceita qualquer `PiStatus` (como o front). **[AUD]** |

**Campos aceitos no `PATCH`** (nada além disto): `exportadorId`,
`fornecedorFreteId`, `fornecedoresCotadosIds` (substitui o conjunto inteiro),
`referenciaCliente`, `licencaImportacao`, `tipoCarga`, `modal`, `navio`,
`origem`, `destino`, `previsaoEmbarque`, `previsaoChegada`, `hblHawb`,
`conhecimentoEmbarque`, `dataLiberacaoMapa`, `dataChegada`,
`dataPresencaCarga`, `numerarioEnviadoEm`, `numerarioPagoEm`, `numeroDi`,
`dataCi`, `dataSiscargo`, `dataIcms`, `canalParametrizacao`,
`dataEncerramento`. Campo `null` limpa um opcional. Fora da lista, de
propósito: `id`, `numero`, `status` (rota própria), `clienteId` **[DECISÃO]**
(trocar o cliente de um PI existente muda quem o vê no portal; se for
necessário, vira ação explícita e auditada), `produtos`, `numerario`,
`comentarios`, `anexos` (têm rotas próprias), `criadoEm`, `atualizadoEm`.
`fornecedorFreteId` e `exportadorId` precisam apontar para empresa ativa com o
relacionamento certo.

**Produtos** (exclusão real):

| Método e rota | Corpo | Resposta |
|---|---|---|
| `POST /interno/processos/{id}/produtos` | `{ nome, quantidade, unidadeMedida }` | `201` + PI completo (2.7) |
| `PATCH /interno/processos/{id}/produtos/{produtoId}` | parcial dos mesmos campos | PI completo (2.7) |
| `DELETE /interno/processos/{id}/produtos/{produtoId}` | | `200` + PI completo (2.7) |

**Numerário** (1:1 com o PI, sem `id` próprio; máquina de estados em
[01-dominio-negocio.md](01-dominio-negocio.md)). Edição só em
`nao_liberado`; fora disso `409 transicao_invalida`.

| Método e rota | Corpo | Resposta | Notas |
|---|---|---|---|
| `PUT /interno/processos/{id}/numerario` | `{ invoice, cotacaoMoeda, tributos: [{ descricao, valor }] }` | `Numerario` | Cria (`nao_liberado`) ou substitui o rascunho. Os itens são substituídos como lista; valores `>= 0`. Só com status `nao_liberado` (ou sem numerário). **[AUD]** |
| `DELETE /interno/processos/{id}/numerario` | | `204` | Só em `nao_liberado`. Exclusão real do numerário e dos itens. **[AUD]** |
| `POST /interno/processos/{id}/numerario/liberar` | | `Numerario` | `nao_liberado` -> `liberado`. **[AUD]** |
| `POST /interno/processos/{id}/numerario/desfazer-liberacao` | | `Numerario` | `liberado` -> `nao_liberado`. **[AUD]** |
| `POST /interno/processos/{id}/numerario/registrar-pagamento` | `{ numerarioPagoEm? }` | `ProcessoImportacao` | `liberado` -> `pago`; preenche `numerarioPagoEm` com a data de hoje se vazia. **[AUD]** |
| `POST /interno/processos/{id}/numerario/enviar` | | `ProcessoImportacao` | Fase 1: só registra `numerarioEnviadoEm` (hoje se vazia). O envio de e-mail e o PDF entram depois, sem mudar a rota. Estados `liberado` e `pago`. |

`cancelado` não tem rota: o domínio ainda não definiu o gatilho (doc 01).
**[DECISÃO]** não inventar `POST .../cancelar` até haver regra.

**Comentários** (soft delete). O comentário vem dentro do detalhe do PI.
`autor` e `usuarioId` **saem da sessão**, não do corpo.

| Método e rota | Corpo | Resposta |
|---|---|---|
| `POST /interno/processos/{id}/comentarios` | `{ texto, visivelNoPortal?, estagio? }` | `201` + `Comentario` |
| `PATCH /interno/processos/{id}/comentarios/{comentarioId}` | `{ texto?, visivelNoPortal? }` | `Comentario` |
| `DELETE /interno/processos/{id}/comentarios/{comentarioId}` | | `204` (`ativo = false`) |

`visivelNoPortal` padrão `false`. Mudar visibilidade é **[AUD]**.
**[DECISÃO]** qualquer usuário interno edita/inativa qualquer comentário (uma
pessoa só); se quiser restringir ao autor, é uma regra no handler.

**Anexos** (exclusão real). O arquivo vai para o disco do servidor, sempre
pela API.

| Método e rota | Corpo | Resposta |
|---|---|---|
| `POST /interno/processos/{id}/anexos` | `multipart/form-data`, um único campo `arquivo` | `201` + `Anexo` criado (ver 2.8) |
| `PATCH /interno/processos/{id}/anexos/{anexoId}` | `{ nomeArquivo?, visivelNoPortal? }` | `200` + `Anexo` atualizado **[AUD]** ao mudar visibilidade |
| `DELETE /interno/processos/{id}/anexos/{anexoId}` | | `204` sem corpo (apaga linha e arquivo) **[AUD]** |
| `GET /interno/processos/{id}/anexos/{anexoId}/download` | | os bytes |

- Teto de 25 MB e allowlist de tipos (configuráveis pelo admin, 2.9), conferindo o conteúdo do arquivo.
  Excedido ou tipo recusado: `422`.
- Download com `Content-Disposition: attachment` para tipos que não sejam
  imagem.
- `Anexo.url` do domínio (object URL local) **deixa de existir**: a tela usa a
  rota de download. `enviadoEm` e `tamanhoBytes` vêm do servidor.

**Link do PI** (lado interno do fluxo de docs/06, seção 2.4). O link é uma
credencial: quem o tem chega à etapa do OTP.

| Método e rota | Resposta | Notas |
|---|---|---|
| `POST /interno/processos/{id}/link` | `201` `{ url, geradoEm }` | Gera o JWT `{ processoId, ver }` e devolve a URL já com o token no **fragmento** (`https://portal.../p/{...}#t=<jwt>`). A URL só é devolvida **nesta resposta**; não é armazenada. `422` se a empresa ou todos os contatos estiverem inativos/sem e-mail ("link inutilizável", aviso na UI). **[AUD]** |
| `POST /interno/processos/{id}/link/revogar` | `204` | Incrementa `link_token_version`: invalida todos os links já emitidos do PI e as sessões abertas por eles. **[AUD]** |
| `GET /interno/processos/{id}/link/acessos` | `{ itens: [{ em, ipTruncado }] }` | Lê `link_acessos` (retenção de 90 dias). |

### 2.3 Empresas e contatos (`Empresa`, `ContatoEmpresa`)

Soft delete em ambos. Não há `DELETE`.

| Método e rota | Corpo | Resposta | Notas |
|---|---|---|---|
| `GET /interno/empresas` | query: `tipo` (relacionamento), `ativo` (`true`/`false`/`todos`, padrão `true`), `busca` | `Empresa[]` (com `contatos`) | Volume pequeno: sem paginação. **[DECISÃO]** devolve ativos e inativos de contatos dentro da empresa; a tela filtra. |
| `GET /interno/empresas/{id}` | | `Empresa` | |
| `POST /interno/empresas` | `{ nomeFantasia, razaoSocial, tiposRelacionamento[], estrangeira, cnpj?, taxId?, pais?, site?, telefone?, email?, contatos?: [{ nome, telefone?, email? }] }` | `201` + `Empresa` | Brasileira exige `cnpj` válido; estrangeira exige `taxId` e `pais`. `409 cnpj_duplicado` se já existe **[DECISÃO]** (unicidade do CNPJ; confirmar com o `especialista-banco`). **[AUD]** |
| `PATCH /interno/empresas/{id}` | parcial: `nomeFantasia`, `razaoSocial`, `tiposRelacionamento`, `estrangeira`, `cnpj`, `taxId`, `pais`, `site`, `telefone`, `email` | `Empresa` | `contatos` não entra aqui. **[AUD]** quando muda `tiposRelacionamento` ou CNPJ. |
| `POST /interno/empresas/{id}/inativar` / `reativar` | | `Empresa` | **[DECISÃO]** inativar empresa com PI aberto é permitido (soft delete não quebra referência), mas o portal e os links dela passam a negar acesso na hora (docs/06, 2.4). A UI deve avisar. **[AUD]** |
| `POST /interno/empresas/{id}/contatos` | `{ nome, telefone?, email? }` | `201` + `ContatoEmpresa` | |
| `PATCH /interno/empresas/{id}/contatos/{contatoId}` | parcial dos mesmos campos | `ContatoEmpresa` | Mudar o e-mail de um contato invalida OTPs em andamento dele. |
| `POST /interno/empresas/{id}/contatos/{contatoId}/inativar` / `reativar` | | `ContatoEmpresa` | Invalida OTPs em andamento. |

### 2.4 Catálogo de tributos (`TributoCatalogo`)

O catálogo é identificado por `TributoCatalogo.id`.

| Método e rota | Corpo | Resposta | Notas |
|---|---|---|---|
| `GET /interno/tributos-catalogo` | query: `ativo` | `TributoCatalogo[]` | |
| `POST /interno/tributos-catalogo` | `{ nome, padrao? }` | `201` + `TributoCatalogo` | Nome único sem diferenciar maiúsculas; se existir **inativo**, reativa e devolve `200` (mesmo comportamento de `adicionarTributoCatalogo`); se ativo, `200` sem alterar. |
| `PATCH /interno/tributos-catalogo/{id}` | `{ padrao? }` | `TributoCatalogo` | Renomear fica fora (o nome identifica o item nas telas). |
| `POST /interno/tributos-catalogo/{id}/inativar` / `reativar` | | `TributoCatalogo` | Soft delete; numerários que já usam o item não mudam. |

### 2.5 Usuários (`Usuario`)

| Método e rota | Corpo | Resposta | Notas |
|---|---|---|---|
| `GET /interno/usuarios` | query: `ativo` | `Usuario[]` | Nunca devolve `auth_id` nem dado de autenticação. |
| `POST /interno/usuarios` | `{ nome, email, cargo?, papel }` | `201` + `Usuario` | Convite: cria a conta de acesso e a linha em `usuarios`, e envia o e-mail de convite. Auto-cadastro continua desligado. **[AUD]** |
| `PATCH /interno/usuarios/{id}` | `{ nome?, cargo?, papel? }` | `Usuario` | `email` imutável **[DECISÃO]** (é o login; trocar exige fluxo próprio). `admin` edita qualquer um; o `desenvolvedor` só o próprio `nome` e `cargo` (`403 proibido` no resto). **[AUD]** |
| `POST /interno/usuarios/{id}/inativar` / `reativar` | | `Usuario` | **Só `admin`** (`403` para o desenvolvedor). `ativo = false` **e** apaga as sessões. `409` ao inativar a si mesmo ou o **último admin ativo** (evita ficar sem acesso, ver break-glass em docs/06, 2.1). **[AUD]** |

**[DECISÃO]** só `admin` cria usuário, altera `papel`, edita outra pessoa,
inativa ou reativa (escalonamento de privilégio: se o desenvolvedor pudesse
promover alguém a `admin`, ou reativar a conta de um ex-usuário, o papel
deixaria de ser um limite). O desenvolvedor lê a lista e ajusta só o próprio
`nome` e `cargo`. As demais rotas valem para os dois papéis (ver a pendência
sobre `empresa-config` e `configuracao-seguranca` em docs/06, seção 8).

### 2.6 Preferências, empresa e segurança (singletons)

| Método e rota | Corpo | Resposta | Notas |
|---|---|---|---|
| `GET /interno/preferencias` | | `PreferenciasSistema` | |
| `PUT /interno/preferencias` | `{ separadorNumeroPi?, proximoNumeroPi? }` | `PreferenciasSistema` | `separadorNumeroPi` só afeta exibição; o `numero` guardado é sempre `PI-{n}`. `proximoNumeroPi` menor ou igual ao maior PI: `422`. Define o próximo valor da sequence (a função `definir_proximo_numero_pi` confere e trava; docs/04). |
| `GET /interno/empresa-config` | | `EmpresaConfig` | `logoHorizontalUrl` e `iconeUrl` são rotas **públicas** da API que servem a imagem (`/api/publico/identidade/...`, seção 2.8). |
| `PATCH /interno/empresa-config` | parcial: `nome`, `razaoSocial`, `cnpj`, `responsavel`, `endereco`, `email`, `telefone`, `dadosBancarios: { banco, agencia, conta, pix }` | `EmpresaConfig` | **[AUD]**: dados bancários são o dado mais sensível exposto ao portal; grava valor anterior e novo. `logoHorizontalUrl`/`iconeUrl` não entram aqui. |
| `POST /interno/empresa-config/imagens/{logo\|icone}` | `multipart/form-data` com a imagem | `EmpresaConfig` | Só PNG, JPG ou WebP (SVG rejeitado, docs/06). |
| `DELETE /interno/empresa-config/imagens/{logo\|icone}` | | `EmpresaConfig` | |
| `GET /interno/configuracao-seguranca` | | `ConfiguracaoSeguranca` | |
| `PATCH /interno/configuracao-seguranca` | parcial dos 6 campos numéricos | `ConfiguracaoSeguranca` | O servidor valida cada valor contra `LIMITES_CONFIGURACAO_SEGURANCA` (fixos no código). Fora do limite: `422` com `campos`. `atualizadoEm`/`atualizadoPor` saem do servidor. **[AUD]** valor anterior e novo. |
| `POST /interno/configuracao-seguranca/restaurar-padrao` | | `ConfiguracaoSeguranca` | **[AUD]** |

`logoHorizontalUrl`/`iconeUrl` são caminhos de rotas públicas da API que servem a
imagem (seção 2.8). Configuração de anexos: seção 2.9.

### 2.7 Estado da implementação das rotas `/interno` (Etapa 3, 2026-12-23)

Implementado e testado (`test/api-interno.test.ts`). O contrato que o front usou
para ligar as telas era o da API local (`referencia/contrato-implementado.md`);
onde ele difere da proposta acima, **vale o que está aqui**.

**Formato das respostas**
- Mutação de **processo** (status, `PATCH`, produtos, comentários, numerário, em
  todas as rotas) devolve o **PI completo** (`ProcessoImportacao`), `200`; `201`
  ao criar PI, produto, comentário e o numerário novo (`PUT`). Não há `204`
  nessas rotas (a exceção são os anexos, 2.8): `DELETE` de produto e de numerário devolve o PI; `DELETE` de comentário
  inativa (`ativo = false`) e o comentário continua na resposta.
- Mutação de empresa ou contato devolve a `Empresa` completa (contatos ativos e
  inativos). Tributo e usuário devolvem a própria entidade.
- `GET /interno/processos` e `GET /interno/empresas` devolvem **array inteiro**,
  sem filtros, paginação nem `ProcessoResumo` (o front mantém tudo em memória).
  Ordem: PIs por `criadoEm` e número decrescentes; empresas por `criadoEm`
  decrescente; catálogo na ordem de cadastro. Filtros, `cursor` e resumo ficam
  para quando a lista crescer.
- Opcional vazio **sai ausente** (nunca `null`). No `PATCH`, `null` (ou `""`)
  limpa um opcional e campo ausente não mexe. Textos que o domínio exige mas
  podem ficar em branco (nome de contato, de produto, descrição de tributo,
  `invoice`, dados da empresa) aceitam `null`/`""` e voltam `""`.
- `criadoEm`, `atualizadoEm`, `enviadoEm` e `Comentario.criadoEm` são instantes
  ISO 8601 UTC; as datas do PI são `YYYY-MM-DD` ("hoje" em `America/Sao_Paulo`).
- Dinheiro, câmbio e quantidade trafegam como `number` e vão ao banco como
  `numeric` (2, 4 e 3 casas, arredondando; tetos das colunas). Negativos: `422`.

**Validação**
- Corpo `strict`: **qualquer campo fora da lista é `422` com motivo
  `campo_nao_permitido`**, inclusive `id`, `numero`, `autor`, `criadoEm`, `ativo`,
  `atualizadoPor` (a proposta de descartar em silêncio os campos "do servidor"
  não foi adotada; o front não devolve o objeto inteiro num `PATCH`).
- Motivos em `campos`: `obrigatorio`, `tipo_invalido`, `formato_invalido`,
  `valor_invalido`, `abaixo_do_minimo`, `acima_do_maximo`, `campo_nao_permitido`,
  `empresa_invalida`, `fornecedor_nao_cotado`. Nunca o valor enviado.
- Identificador de rota que não é UUID: `400 requisicao_invalida`; UUID que não
  existe (ou de outro PI): `404`. UUID inválido no corpo: `422`.
- Ações sem dados (`inativar`, `liberar`...) aceitam corpo ausente ou `{}`.

**Regras por recurso**
- *Processos*: `POST` só aceita `{ clienteId, modal }` (cliente ativo com papel
  `cliente`). O número vem do gatilho (`nextval` da sequence `pi_numero_seq`), no insert;
  um insert que falha deixa um salto na numeração (aceito), nunca um número repetido. `PATCH` com a lista de 2.2; exportador e fornecedores precisam ser
  empresas ativas com o papel certo (conferido só no que muda); o fornecedor
  aceito precisa estar entre os cotados e tirar a cotação do aceito o desfaz;
  `fornecedoresCotadosIds` substitui o conjunto e **preserva a ordem enviada**.
  Cada escrita trava a linha do PI (`for update`): duas edições não se misturam.
  A versão esperada (`atualizadoEm` -> `409 conflito_versao`) e a
  `Idempotency-Key` **não** foram implementadas.
- *Numerário*: `PUT` cria (`201`) ou substitui o rascunho (`200`); `registrar-pagamento`
  aceita `{ numerarioPagoEm? }` (mantém a data existente, senão hoje); `enviar`
  vale em `liberado` e `pago` e só registra a data. Cada item é ligado ao
  catálogo pelo nome, sem diferenciar maiúsculas (FK opcional). Estado errado:
  `409 transicao_invalida`; sem numerário: `404`.
- *Empresas*: CNPJ, `taxId` e país são **opcionais** mesmo conforme `estrangeira`
  (a proposta exigia). CNPJ, quando informado, tem os dígitos conferidos (inclusive
  o alfanumérico) e é único (`409 cnpj_duplicado`, contando inativas); e-mail tem o
  formato conferido; as duas regras valem só quando o valor muda. Na criação
  `tiposRelacionamento` tem pelo menos um item; no `PATCH` pode ficar `[]`. Não há
  `DELETE`.
- *Catálogo*: `PATCH` só `padrao` (renomear: `422`). `POST` de nome já existente
  responde `200` (reativando, se estava inativo).
- *Usuários*: `papel` padrão `admin`; `PATCH` só `nome`, `cargo` e `papel` (e-mail
  imutável); nunca devolve `auth_id`. **Só `admin` cria usuário, muda `papel`, edita outra pessoa, inativa e reativa**
  (`403 proibido` para o desenvolvedor, que só ajusta o próprio `nome` e `cargo`); o resto vale para os dois papéis.
  `409`: `email_duplicado`, `auto_inativacao`, `ultimo_admin` (inativar ou
  rebaixar o último admin ativo). Inativar apaga as sessões. Convite por e-mail:
  `docs/06`, seção 2.7.
- *Preferências*: `PATCH` **e** `PUT` (mesma função, parcial: `docs/07` dizia PUT, o
  front usa PATCH); `proximoNumeroPi` menor ou igual ao maior PI existente: `422
  abaixo_do_minimo` (checado no banco por `definir_proximo_numero_pi`, com lock; valor acima de 999.999.999: `422`).
  O mesmo vale para `npm run pi:definir-proximo` (docs/08, seção 3).
- *Dados da empresa*: `GET` sempre devolve todas as strings; logo e ícone: seção 2.8. Dados bancários mudam com auditoria de antes e depois.
- *Segurança*: valida cada campo contra `LIMITES_CONFIGURACAO_SEGURANCA`;
  `atualizadoEm`/`atualizadoPor` só aparecem depois da primeira alteração por um
  usuário.

**Autorização:** toda rota exige sessão plena (negado por padrão). Papel e usuário
vêm da sessão e do banco a cada requisição; `autor` e `usuarioId` do comentário
e os campos de auditoria saem da sessão. As rotas internas não têm escopo de
empresa (os dois papéis veem tudo); o isolamento por empresa é do portal.

**Auditoria** (`auditoria`, na mesma transação da escrita): `processo.criado`,
`processo.status_alterado`, `processo.atualizado` (só `numerarioEnviadoEm`,
`numerarioPagoEm`, `numeroDi`), `numerario.gravado|liberado|liberacao_desfeita|pago|enviado|excluido`,
`comentario.visibilidade_alterada`, `empresa.criada|atualizada|inativada|reativada`
(CNPJ e papéis), `tributo_catalogo.*`, `usuario.criado|atualizado|inativado|reativado`,
`preferencias.atualizada`, `empresa_config.atualizada`,
`configuracao_seguranca.atualizada`. Sem texto de comentário, contatos, e-mails,
senhas nem tokens.

**Pendente neste grupo:** link do PI (etapas seguintes);
limite de requisições nas rotas `/interno`. Leitura da auditoria do PI: seção 2.10. Anexos e imagens da empresa: seção 2.8.

### 2.8 Anexos, logo e ícone (Etapa 4, 2026-12-24)

Implementado e testado (`test/arquivos.test.ts`). Onde difere da proposta de 2.2 e 2.6,
**vale o que está aqui**.

**Rotas** (todas com sessão plena e, nas escritas, `Origin` conhecida; os dois papéis podem tudo,
como no resto de `/interno`, **exceto** a leitura de logo e ícone, que é pública e fica em `/api/publico`):

| Método e rota | Resposta |
|---|---|
| `POST /interno/processos/{id}/anexos` | `201` + `Anexo` criado (só ele) |
| `GET /interno/processos/{id}/anexos/{anexoId}/download` | bytes |
| `PATCH /interno/processos/{id}/anexos/{anexoId}` | `200` + `Anexo` atualizado (só ele) |
| `DELETE /interno/processos/{id}/anexos/{anexoId}` | `204` sem corpo |
| `POST /interno/empresa-config/imagens/{logo\|icone}` | `200` + `EmpresaConfig` (substitui a anterior) |
| `DELETE /interno/empresa-config/imagens/{logo\|icone}` | `200` + `EmpresaConfig` (idempotente) |
| **`GET /publico/identidade/{logo\|icone}`** (**pública**, sem sessão) | bytes da imagem; `404` se não houver |
| `GET /interno/anexos/tipos-aceitos` | tipos e tamanho que o upload aceita agora (seção 2.9) |

- **Resposta é só o `Anexo`** (decisão do usuário, 2026-12-25; substitui o PI completo da Etapa 4):
  `POST` `201` com o `Anexo` criado, `PATCH` `200` com o `Anexo` atualizado (sem mudança: o mesmo
  `Anexo`), `DELETE` `204` sem corpo. O front atualiza a lista de anexos do PI com o que recebeu ou
  removeu, sem esperar o PI. As escritas continuam na transação (a linha do PI é tocada, então
  `atualizadoEm` do PI muda, e a auditoria vai junto). `Anexo` ganha `nomeArquivo`, `nomeOriginal`, `tipoMime`,
  `tamanhoBytes`, `enviadoEm` (instante ISO) e `visivelNoPortal` (campos opcionais ausentes saem ausentes); **não há `url`**: o download
  é a rota acima. Novo anexo nasce com `visivelNoPortal = false`.
- **Upload**: `multipart/form-data` com **uma** parte de arquivo no campo `arquivo`. Qualquer outro
  campo, outro nome de campo ou segundo arquivo é `422` (`campo_nao_permitido`); sem arquivo,
  `obrigatorio`; vazio, `arquivo_vazio`; corpo que não é multipart, `415 tipo_conteudo_invalido`.
  O corpo é lido em streaming para um temporário em disco (nunca inteiro na memória).
- **Limites**: anexo até 25 MB (teto; a administração pode baixar, seção 2.9); imagem 2 MB, até 4096 px (logo) e 1024 px (ícone). Acima: `422`
  `acima_do_maximo`. Imagem com cabeçalho ilegível: `imagem_invalida`.
- **Tipos** (padrão de fábrica; a administração escolhe um subconjunto, seção 2.9; decididos pelo conteúdo, nunca pelo `Content-Type` nem pela extensão): PDF, PNG, JPEG,
  WebP, XLSX (sem macro), DOCX (sem macro), XLS (só com extensão `.xls`; o conteúdo não distingue de
  `.doc`), CSV e XML (texto sem HTML/SVG/script; a extensão decide, porque o conteúdo não identifica
  o formato). SVG, HTML, executáveis, ZIP genérico, `.doc`, `.txt`: `422 tipo_nao_permitido`. Logo e
  ícone: só PNG, JPEG e WebP.
- **Nomes**: o nome enviado é só metadado e passa por sanitização (último componente do caminho,
  sem controle, sem inversão de direção, sem nome reservado do Windows, até 150 caracteres).
  `nomeOriginal` guarda o nome enviado já sanitizado; `nomeArquivo` (editável) recebe a extensão
  do tipo real quando a enviada não confere (`a.exe` com conteúdo PDF vira `a.exe.pdf`). O mesmo
  vale no `PATCH`. Em disco o nome é sempre um UUID gerado pelo servidor.
- **Download**: `Content-Type` do tipo detectado (guardado em `tipo_mime`), `Content-Length`,
  `Content-Disposition` com `filename` ASCII e `filename*` UTF-8, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: no-store`. Só imagem
  validada vai `inline`; o resto é `attachment`. Anexo de outro PI, inexistente ou cujo arquivo
  sumiu do disco: `404`; id que não é UUID: `400`.
- **Imagens**: `EmpresaConfig.logoHorizontalUrl`/`iconeUrl` são `/api/publico/identidade/{logo|icone}?v={uuid}`
  (o `v` muda a cada upload). **A leitura é pública** (decisão do usuário, 2026-12-25: a tela de login mostra
  o logo): é a única rota que serve arquivo sem sessão, marcada `config.publica` e listada em docs/06,
  seção 3.1. **Fica fora de `/interno`** (que continua significando "exige sessão") e serve só
  esses dois arquivos, nunca outro dado da empresa. A rota `GET /interno/empresa-config/imagens/{tipo}` **deixou
  de existir** (404 com sessão, 401 sem). Resposta: `200` com a imagem inline, `nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox`, sem cookie; `404` se não houver imagem ou se o
  tipo não for `logo`/`icone`. Cache: com `?v=` igual à versão atual, `public, max-age=31536000, immutable`; sem `v` ou
  com `v` antigo, `public, no-cache` + `ETag` (`If-None-Match` igual: `304`). Assim a tela de login pode usar
  `/api/publico/identidade/logo` sem saber o `v`. `POST`/`DELETE` continuam em `/interno` com sessão e Origin;
  `PATCH /empresa-config` continua recusando as duas URLs.
- **Consistência**: o upload só vira definitivo (rename atômico a partir de `tmp/`) dentro da
  transação, depois do INSERT; se o INSERT, a auditoria ou o commit falham, o arquivo é apagado. A
  exclusão apaga a linha, confirma e só então apaga o arquivo (falha ao apagar vira log de erro, sem
  nome nem caminho).

**Auditoria** (sem nome de arquivo nem conteúdo): `anexo.enviado` (processo, tipo, tamanho),
`anexo.visibilidade_alterada` (antes e depois), `anexo.excluido`,
`empresa_config.imagem_alterada` e `empresa_config.imagem_removida`.

### 2.9 Tipos de anexo configuráveis (2026-12-25)

A lista de tipos aceitos em anexos de PI e o tamanho máximo são configurados pela administração, **dentro de um
catálogo fechado no código** (`src/armazenamento/tipos.ts`: chave, extensão, MIME, detector por conteúdo, inline ou
attachment). Tipo fora do catálogo é impossível (SVG, HTML, executável, ZIP genérico, `.doc`, macros); a validação
pelo conteúdo nunca é desligada. Catálogo: `pdf`, `png`, `jpeg`, `webp`, `xlsx`, `docx`, `xls`, `csv`, `xml`.
Padrão inicial: todos, 25 MB. Teto rígido de tamanho: 25 MB. Logo e ícone não dependem disso (só PNG, JPEG, WebP, 2 MB).

| Método e rota | Papel | Corpo | Resposta |
|---|---|---|---|
| `GET /interno/configuracao-anexos` | **admin** | | `ConfiguracaoAnexos` |
| `PUT /interno/configuracao-anexos` | **admin** | `{ tiposPermitidos: string[], tamanhoMaximoMb: number }` (os dois, `strict`) | `ConfiguracaoAnexos` |
| `POST /interno/configuracao-anexos/restaurar-padrao` | **admin** | | `ConfiguracaoAnexos` |
| `GET /interno/anexos/tipos-aceitos` | qualquer usuário com sessão | | `{ tipos: TipoAnexoCatalogo[], tamanhoMaximoMb, tamanhoMaximoBytes }` |

- `ConfiguracaoAnexos`: `{ tiposPermitidos, tamanhoMaximoMb, tetoMb: 25, catalogo: TipoAnexoCatalogo[], atualizadoEm?, atualizadoPor? }`;
  `TipoAnexoCatalogo`: `{ chave, rotulo, extensoes: string[], mime }`. `tiposPermitidos` volta na ordem do catálogo.
  `atualizadoEm`/`atualizadoPor` só depois da primeira alteração por usuário.
- Desenvolvedor: `403 proibido` nas três rotas de administração. Sem sessão: `401`. Escrita sem Origin conhecida: `403`.
- Validação (`422 validacao`, motivos em `campos`): chave fora do catálogo (`tiposPermitidos`, `valor_invalido`), lista vazia
  (`obrigatorio`), repetida (`valor_invalido`), `tamanhoMaximoMb` fora de 1..25 (`abaixo_do_minimo`/`acima_do_maximo`),
  não inteiro ou campo a mais/ausente.
- O upload lê a configuração do banco **a cada requisição**: a mudança vale no próximo envio. Tipo desabilitado: `422`
  `tipo_nao_permitido`; acima do limite: `422 acima_do_maximo`. Anexos já guardados continuam baixáveis e renomeáveis
  qualquer que seja a configuração.
- Auditoria `configuracao_anexos.atualizada` (só chaves e tamanho; antes e depois; nada quando o valor não muda).
- O front usa `GET /interno/anexos/tipos-aceitos` para o `accept` do `<input>` e a mensagem de limite.

**Fora desta etapa**: download pelo portal e pelo link do PI (a regra `visivelNoPortal` já está
no banco e nas views `portal.*`; as rotas entram com o portal), antivírus (docs/08, seção 5) e cota
de disco por PI.

### 2.10 Auditoria do PI (2026-12-29)

`GET /interno/processos/{id}/auditoria`: histórico do PI para a tela de logs. Sessão plena; `admin` e
`desenvolvedor` leem. `404 nao_encontrado` se o PI não existe, `400 requisicao_invalida` se o id não é UUID.
Só leitura (a tabela é append-only; `netuno_app` só tem `INSERT` e `SELECT`).

- **Query** (estrita; parâmetro desconhecido dá `422`): `acao` (nome exato, ex. `processo.status_alterado`),
  `de` e `ate` (`YYYY-MM-DD`, inclusivos, dia em `America/Sao_Paulo`; `de` > `ate` dá `422`), `limite`
  (1 a 100, padrão 50) e `cursor` (o `proximoCursor` da página anterior; inválido dá `422`).
- **Ordem**: do mais recente ao mais antigo (desempate por id). Paginação por cursor opaco, estável mesmo
  com eventos novos chegando.
- **Resposta**: `{ itens: EventoAuditoria[], proximoCursor: string | null }`; `null` na última página.
  `EventoAuditoria`: `id`, `criadoEm` (ISO 8601 UTC), `acao`, `entidade` (`processos`, `comentarios` ou
  `anexos`), `entidadeId`, `autor` (`{ id, nome, papel }`, `papel` o do momento da ação; `null` para ações
  do sistema; usuário inativo continua aparecendo) e `mudancas: { campo, antes, depois }[]` (só campos que
  mudaram; `null` onde não havia valor).
- **Ligação ao PI**: coluna `auditoria.processo_id` (migração `20261229000000`, preenchida também para o
  histórico anterior). Os pontos que auditam o PI, o numerário, os comentários e os anexos gravam o id do PI.
  Produtos e fornecedores cotados não são auditados hoje, logo não aparecem.
- **Não saem**: IP, e-mail do autor, `usuarioId`/`grupo` crus, `processoId` (é só a ligação) e qualquer chave
  de `valor_anterior`/`valor_novo` com nome de senha, token, TOTP, código, hash, e-mail, documento ou dado
  bancário (filtro na leitura, defesa em profundidade). Texto de comentário e nome de arquivo nunca são gravados.
- `Cache-Control: no-store`. Uma consulta com `join` em `usuarios` (sem N+1).

## 3. Rotas do portal (`/portal/*`)

Sessão do portal (TOTP obrigatório). Somente leitura. O `empresa_id` vem de
`portal_usuarios` por `auth_id`; a API checa `ativo` da conta **e** da
empresa a cada request. Toda leitura passa pelo módulo único
`buscarProcessosDoCliente` e pelo usuário de banco somente leitura sobre as
views `portal.*` (docs/06, seção 3).

Acesso a PI de **outra empresa**, ou inexistente, responde `404
nao_encontrado` (nunca `403`), com o mesmo corpo nos dois casos.

| Método e rota | Resposta | Notas |
|---|---|---|
| `GET /portal/eu` | `{ email, empresa: { nomeFantasia } }` | |
| `GET /portal/processos` | `{ itens: ProcessoPortalResumo[], proximoCursor? }` | Só PIs da empresa do token. Query: `status`, `limite`, `cursor`. |
| `GET /portal/processos/{id}` | `ProcessoPortal` | |
| `GET /portal/processos/{id}/anexos/{anexoId}/download` | os bytes | Só anexo com `visivelNoPortal`; senão `404`. |
| `GET /portal/processos/{id}/pagamento` | `DadosPagamentoPortal` | Dados bancários e PIX. **[DECISÃO]** só no estágio "Pagamento Disponível", que defino como **numerário em `liberado`** (aguardando pagamento); fora disso `404`. Confirmar a definição de "Pagamento Disponível" (docs/01 só cita o nome). |

### 3.1 DTO do portal (allowlist)

O portal **nunca** devolve `ProcessoImportacao`. Os tipos abaixo são os únicos
formatos de saída (espelham as colunas das views `portal.*`). **[DECISÃO]**
os nomes `ProcessoPortal` etc. são meus; não existem em `domain.ts` e só são
criados quando o portal for construído.

```ts
interface ProcessoPortal {
  id: string
  numero: string                // "PI-{n}", cru; formatação é do app do portal
  status: PiStatus
  modal: Modal
  referenciaCliente?: string
  exportadorNome?: string       // nome, não o id nem a Empresa
  licencaImportacao?: boolean
  tipoCarga?: TipoCarga
  navio?: string
  origem?: string
  destino?: string
  previsaoEmbarque?: string
  previsaoChegada?: string
  hblHawb?: string
  conhecimentoEmbarque?: string
  dataLiberacaoMapa?: string
  dataChegada?: string
  dataPresencaCarga?: string
  numerarioEnviadoEm?: string
  numerarioPagoEm?: string
  numeroDi?: string
  dataCi?: string
  dataSiscargo?: string
  dataIcms?: string
  canalParametrizacao?: CanalParametrizacao
  dataEncerramento?: string
  criadoEm: string
  atualizadoEm: string
  produtos: { id: string; nome: string; quantidade: number; unidadeMedida: UnidadeMedida }[]
  numerario?: {                 // ausente se não existe ou está em digitação
    invoice: string
    cotacaoMoeda: number
    status: NumerarioStatus     // 'liberado' | 'pago' | 'cancelado'
    tributos: { descricao: string; valor: number }[]
  }
  comentarios: { id: string; texto: string; criadoEm: string; estagio?: PiStatus }[]
  anexos: { id: string; nomeArquivo: string; tipoMime?: string; tamanhoBytes: number; enviadoEm: string }[]
}

// Resumo para a lista (sem produtos, numerário, comentários e anexos).
type ProcessoPortalResumo = Pick<
  ProcessoPortal,
  | 'id' | 'numero' | 'status' | 'modal' | 'referenciaCliente' | 'exportadorNome'
  | 'origem' | 'destino' | 'previsaoEmbarque' | 'previsaoChegada' | 'atualizadoEm'
>

interface DadosPagamentoPortal {
  nome: string
  razaoSocial: string
  cnpj: string
  banco: string
  agencia: string
  conta: string
  pix: string
}
```

Nunca saem: `clienteId`, `fornecedorFreteId`, `fornecedoresCotadosIds`,
cotações, honorários e margens (se vierem a existir), comentários privados
(`visivelNoPortal = false`) e inativos, `autor`/`usuarioId`, `nomeOriginal`,
`storage_path`/`url` de anexo, `link_token_version`, qualquer campo de
`Usuario`, `Contato` e `portal_usuarios`. Comentário e anexo são filtrados
**no servidor** (padrão oculto).

## 4. Rotas do link por PI (`/link/*`)

Fluxo de docs/06, seção 2.4. Dois tokens, dois `typ`, que a API exige
por rota:

1. **JWT do link** (`typ: "link"`, `{ processoId, ver }`, vindo do fragmento
   `#t=` da URL). Abre **só** a etapa de verificação.
2. **Sessão do OTP** (`typ: "link-sessao"`, `{ processoId, contatoId, ver }`,
   duração absoluta configurável, padrão 4 h, não renova). Libera a leitura.

Nenhum dos dois serve em `/interno` ou `/portal`, e vice-versa. A API
**não usa cache** nessa verificação e confere a cada request: `ver ==
link_token_version`, status do PI, expiração (30 dias após
encerramento/cancelamento, configurável) e **empresa ativa**. Cada acesso
bem-sucedido grava `link_acessos` (IP truncado). Respostas com
`Referrer-Policy: no-referrer` e `Cache-Control: no-store`.

| Método e rota | Token | Corpo | Resposta | Notas |
|---|---|---|---|---|
| `GET /link/verificacao` | link | | `{ contatos: [{ id, emailMascarado }] }` | **Só** os contatos ativos com e-mail da empresa, e-mail mascarado (`j***@fiorini.com.br`: 1 caractere + domínio). Nada mais do PI. Sem contatos elegíveis: `404`. |
| `POST /link/otp` | link | `{ contatoId }` | `202` `{ reenvioPermitidoEm }` | O cliente envia o **id do contato**, nunca o endereço. Gera 6 dígitos (CSPRNG), guarda só o HMAC, envia por e-mail. Limites configuráveis (`/admin/seguranca`): intervalo mínimo entre envios e envios/hora por PI e por contato. Excedido: `429` com `Retry-After`. |
| `POST /link/otp/confirmar` | link | `{ contatoId, codigo }` | `200` `{ sessao, expiraEm }` | `sessao` é o token de sessão (`typ: "link-sessao"`). Código de uso único; tentativas limitadas por código (depois invalida). **Mesma resposta (`401 nao_autenticado`) para código errado, expirado, usado ou invalidado.** |
| `GET /link/processo` | sessão | | `ProcessoPortal` | O PI vem do token, não da URL (nada para um id forjado). Mesmo DTO do portal. |
| `GET /link/processo/anexos/{anexoId}/download` | sessão | | os bytes | Só `visivelNoPortal`. |
| `GET /link/processo/pagamento` | sessão | | `DadosPagamentoPortal` | Mesma regra de estágio do portal. |

No front, essas chamadas usam `api.get(..., { token })`: o token é explícito
(lido do fragmento e depois da sessão em memória) e um `401` **não** encerra a
sessão interna. A sessão do OTP fica em memória, nunca em `localStorage`.

## 5. Fora deste contrato

- **Contas do portal** (`portal_usuarios`): convidar/inativar o contato da
  empresa precisa de rotas internas
  (algo como `/interno/empresas/{id}/portal-usuarios`) e **[DOMÍNIO]** de um
  tipo em `domain.ts`, que hoje não existe. Fica para quando o portal entrar.
- **Auditoria**: a rota de leitura do PI existe (seção 2.10); falta o tipo em `domain.ts`, que é do front
  (sugestão em `docs/pendencias-front.md`).
- **Geração do PDF do numerário** e envio real de e-mail: o contrato só
  reserva `numerario/enviar`. Rotas de PDF virão com a geração.
- **BI e Boas-vindas**: hoje calculam no front a partir da lista de
  processos. **[DECISÃO]** manter assim no lote 2 (com o resumo em mãos);
  endpoints agregados (`/interno/indicadores`) só se a lista ficar grande.

## 6. Mapa Contexto -> rotas (para o lote 2)

| Função do Context | Rota |
|---|---|
| `criarProcesso` | `POST /interno/processos` |
| `atualizarProcesso` | `PATCH /interno/processos/{id}` (e as rotas de numerário) |
| `alterarStatus` | `POST /interno/processos/{id}/status` |
| `adicionarComentario` / `atualizarComentario` / `inativarComentario` | `.../comentarios` |
| `adicionarAnexos` / `atualizarAnexo` / `removerAnexo` | `.../anexos` |
| `alternarFornecedorCotado` / `definirFornecedorAceito` | `PATCH` com `fornecedoresCotadosIds` / `fornecedorFreteId` |
| `adicionarProduto` / `atualizarProduto` / `removerProduto` | `.../produtos` |
| `criarEmpresa` / `atualizarEmpresa` / `alternarAtivoEmpresa` | `/interno/empresas` |
| `adicionarContato` / `atualizarContato` / `inativarContato` | `.../contatos` |
| `TributosCatalogoContext` (3 funções) | `/interno/tributos-catalogo` |
| `UsuariosContext` | `/interno/usuarios` |
| `PreferenciasContext` | `/interno/preferencias` |
| `EmpresaConfigContext` | `/interno/empresa-config` |
| `ConfiguracaoSegurancaContext` | `/interno/configuracao-seguranca` |

Os Contexts hoje têm mutações **síncronas** (`setState`). Com a API viram
assíncronas, com estado de carregamento/erro por operação; essa mudança de
assinatura é o principal custo do lote 2 e vale um desenho próprio (atualização
otimista ou aguardar a resposta).
