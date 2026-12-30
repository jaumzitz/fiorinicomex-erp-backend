# Pendências para o front

Registro de mudanças que o back-end precisa que o front faça (o front não é
editado a partir deste repositório).

## Etapa 1 (2026-12-22)

- Nenhuma mudança exigida ainda. `GET /api/saude` responde
  `{ "status": "ok", "banco": "ok" }` (200) ou
  `{ "status": "erro", "banco": "indisponivel" }` (503).
- Para as próximas etapas, o Vite precisará de proxy de `/api` para
  `http://127.0.0.1:3000` (mesma origem, cookie `httpOnly`).
- **Número do PI**: decidido em 2026-12-25 (sequence; ver a seção do fim deste arquivo).
- Inconsistência de verbo no contrato: `docs/07` diz `PUT /interno/preferencias`
  e `docs/09` diz `PATCH`. Definir na Etapa 3.

## Etapa 2: autenticação (2026-12-22)

Rotas do Better Auth conferidas na versão instalada (1.7.31). Os caminhos, os
corpos e o código `INVALID_TWO_FACTOR_COOKIE` do `provedor-api.ts` **batem**.
Detalhes e diferenças:

1. **Proxy do Vite**: `/api` -> `http://127.0.0.1:3000`, sem reescrever o header
   `Origin` (a API recusa escrita sem `Origin` conhecido: `http://localhost:5173`
   é o padrão; outras origens em `ORIGENS_PERMITIDAS`). O proxy também precisa
   cobrir o `GET /api/auth/reset-password/{token}` (o link do e-mail, que
   responde 302 para `/redefinir-senha?token=...`).
2. **Cookie `__Host-netuno.session_token`** (Secure, SameSite=Strict): o Chrome e
   o Firefox aceitam em `http://localhost`; o Safari não. Sempre
   `credentials: 'same-origin'` (padrão do fetch na mesma origem).
3. **Sessão sem TOTP**: `GET /interno/eu` responde `403 totp_pendente` (não 401)
   enquanto o TOTP não foi confirmado. `iniciar()` já trata qualquer erro como
   anônimo, então nada muda; só não use esse 403 como "sessão expirada".
4. **Respostas de erro das rotas `/auth/*`** são do Better Auth
   (`{ message, code }`). Diferenças que o `postarCredencial` hoje trata como erro
   genérico ou como "código inválido":
   - `400 TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE`: 5 códigos TOTP errados invalidam
     o desafio; o front deveria voltar à etapa da senha (como em
     `INVALID_TWO_FACTOR_COOKIE`).
   - `429` (limite por IP ou bloqueio da conta; corpo `{ codigo:
     "limite_excedido" }`, cabeçalho `Retry-After`) e `422` (corpo fora do
     formato) passam como `ErroApi`: mostrar "muitas tentativas, aguarde".
   - `400 PASSWORD_TOO_SHORT` / `PASSWORD_TOO_LONG` em `reset-password`: o front
     trata 400 como "link inválido". Validar 12 a 128 caracteres na tela antes de
     enviar.
5. A resposta do `verify-totp` traz `user.twoFactorEnabled` possivelmente
   desatualizado: o front já usa `/interno/eu` depois, mantenha assim.
6. O corpo do login e do `verify-totp` **não traz `token`** (só o cookie).
7. `request-password-reset`: `redirectTo` precisa ser de uma origem permitida; senão
   a API recusa. O front já envia `${origin}/redefinir-senha`.
8. Convite de usuário (`&convite=1`): implementado na Etapa 3 (ver abaixo); entrou com a
   gestão de usuários (Etapa 3).

## Etapa 3: cadastros e processos (2026-12-23)

Rotas `/api/interno/*` implementadas conforme o contrato com que o front foi
ligado (`docs/07`, seção 2.7). O que muda ou precisa de atenção no front:

1. **Datas de auditoria viram instantes ISO.** `criadoEm`/`atualizadoEm` do PI,
   `Comentario.criadoEm`, `Anexo.enviadoEm` e `Usuario.criadoEm` chegam como
   `2026-12-23T14:05:00.000Z` (a API local mandava `YYYY-MM-DD`). Formatar com
   `new Date(...)` e fuso `America/Sao_Paulo`; as datas do PI (`previsaoEmbarque`
   etc.) continuam `YYYY-MM-DD`. Ordenar por `criadoEm` já funciona como texto.
2. **Número do PI** sem zeros à esquerda (`PI-994`, não `PI-0994`).
3. **Erros**: `409` com `codigo` `cnpj_duplicado`, `email_duplicado`,
   `transicao_invalida`, `auto_inativacao` e `ultimo_admin` (inativar a si mesmo
   ou o último administrador); `403 proibido` quando o desenvolvedor tenta criar
   usuário ou mudar `papel` (esconder esses botões para o papel
   `desenvolvedor`); `400 requisicao_invalida` para id mal formado. Os motivos
   de validação (`campos[].motivo`) são os de `07`, seção 2.7.
4. **Usuário convidado**: `POST /interno/usuarios` cria a conta e envia o e-mail
   com o link `/redefinir-senha?token=...&convite=1`; a tela de redefinição deve
   tratar `convite=1` ("Defina sua senha") e, depois de definir a senha, levar ao
   login (o TOTP é cadastrado no primeiro acesso). O convidado só passa a ver
   `ativo` e `papel` da lista; `email` não muda (campo no `PATCH` dá `422`).
5. **Sem 204**: `DELETE` de produto, comentário e numerário devolvem o PI
   completo (200), como o front já espera.
6. **`proximoNumeroPi`**: o `PATCH /interno/preferencias` (ou `PUT`) recusa valor
   até o maior PI existente com `422` e `campos: [{ campo: "proximoNumeroPi",
   motivo: "abaixo_do_minimo" }]`.
7. **`EmpresaConfig`**: `logoHorizontalUrl` e `iconeUrl` só aparecem depois do
   upload (Etapa 4).
8. **Dados de demonstração** (`npm run seed:demo` no back-end) reproduzem o mock
   com ids em UUID novos: não dependa de ids como `emp-1` nem `pi-1` em testes
   do front contra a API.
9. **Ainda não existem** (Etapa 5 em diante): link do
   PI, versão esperada no `PATCH` e `Idempotency-Key`. (`GET .../auditoria` já existe: veja a seção Auditoria do PI.)

## Etapa 4: anexos e imagens da empresa (2026-12-24)

Rotas e regras em `docs/07`, seção 2.8. O que o front precisa fazer ou saber:

1. **Upload**: `POST /api/interno/processos/{id}/anexos` com `FormData` e **um** campo
   `arquivo` (nenhum campo extra: `visivelNoPortal` não vai no upload; depois use o `PATCH`).
   Um arquivo por requisição; vários arquivos = várias chamadas em sequência (cada resposta é o
   `Anexo` daquele arquivo). **Não defina `Content-Type`** (o navegador coloca o
   `boundary`). Idem para `POST /api/interno/empresa-config/imagens/{logo|icone}`, campo `arquivo`.
2. **ATUALIZADO em 2026-12-25 (decisão do usuário): a resposta NÃO é o PI completo.** `POST` `201` com só
   o `Anexo` criado; `PATCH` `200` com só o `Anexo` atualizado; `DELETE` `204` **sem corpo** (não chame
   `.json()`). O front atualiza a lista local de anexos do PI a partir do `Anexo` devolvido (inserir ou
   substituir por `id`) ou removido (tirar o `id` da URL), sem esperar o PI inteiro. `PI.atualizadoEm` muda no
   servidor mas não vem na resposta; se a tela depende dele, releia o PI.
3. **`Anexo.url` deixa de existir.** O link de abrir e o botão de baixar usam
   `/api/interno/processos/{processoId}/anexos/{anexoId}/download` (cookie de sessão, mesma
   origem). PDF, planilha e documentos baixam (`attachment`); só imagem abre inline. A miniatura
   da linha pode usar a mesma URL para imagens (`<img src>` funciona com o cookie).
4. **Erros de upload** (`422 validacao`, `campos: [{ campo: "arquivo", motivo }]`): `acima_do_maximo`
   (25 MB; imagens da empresa 2 MB e 4096 px/1024 px), `tipo_nao_permitido`, `arquivo_vazio`,
   `obrigatorio`, `campo_nao_permitido`, `imagem_invalida`; `415 tipo_conteudo_invalido` se o corpo
   não for multipart. Tipos aceitos: PDF, PNG, JPEG, WebP, XLSX, XLS, DOCX, CSV e XML (a lista decide
   pelo conteúdo; o filtro `accept` do `<input>` é só comodidade). SVG, HTML, ZIP, `.doc`, `.txt` e
   planilhas com macro são recusados. Validar tamanho no cliente antes de enviar evita subir 25 MB à toa.
5. **Nome do anexo**: o servidor sanitiza (sem caminho, sem caracteres de controle) e corrige a
   extensão para a do tipo real (`foto.exe` com PDF dentro vira `foto.exe.pdf`). `nomeArquivo` volta
   no PI; mostre o que a API devolveu, não o nome local. `nomeOriginal` é o nome enviado sanitizado.
6. **`EmpresaConfig.logoHorizontalUrl` / `iconeUrl`** passam a vir depois do upload, como
   `/api/publico/identidade/logo?v=<uuid>` (**mudou em 2026-12-25**; ver abaixo); usar direto em `<img src>`.
   Cada upload muda o `v` (cache). `DELETE` devolve a `EmpresaConfig` sem a URL.
7. O proxy do Vite precisa repassar `multipart/form-data` sem alterar o corpo (o padrão já faz).
   Limite de 25 MB no corpo; em produção o Caddy também precisa aceitar (padrão sem limite).

## Mudanças de 2026-12-25 (sequence do PI, logo público, tipos de anexo)

1. **Número do PI por sequence.** Pode haver saltos (PI-7 e depois PI-9) quando um cadastro falha; nunca
   repete. Não presuma numeração contígua. `GET /interno/preferencias` devolve em `proximoNumeroPi` o número
   que o próximo PI vai receber (se outro PI for criado antes, o número real será maior). O `PATCH` com
   `proximoNumeroPi` menor ou igual ao maior PI existente dá `422` (`abaixo_do_minimo`; acima de 999.999.999
   também `422`). Pode-se **baixar** o próximo até maior + 1 (útil depois de saltos). O contrato é o mesmo.
2. **Logo e ícone públicos (tela de login).** Nova rota **sem sessão**: `GET /api/publico/identidade/logo`
   (e `/icone`); `404` se a empresa não tiver imagem (mostre o fallback). Sem `?v=` ela sempre revalida
   (`ETag`); com o `?v=` da `EmpresaConfig` o navegador guarda por um ano. As URLs de `EmpresaConfig` mudaram
   de `/api/interno/empresa-config/imagens/{tipo}` para `/api/publico/identidade/{tipo}`: use o que a API
   devolver, não monte a URL com o prefixo antigo (a rota antiga foi removida). O proxy do Vite já cobre `/api`.
   `POST`/`DELETE` das imagens continuam em `/api/interno/empresa-config/imagens/{tipo}`, com sessão.
3. **Anexos: respostas** (veja 2 da Etapa 4): `POST` `201` + `Anexo`; `PATCH` `200` + `Anexo`; `DELETE` `204`
   sem corpo. O objeto `Anexo` é o mesmo que vem dentro de `ProcessoImportacao.anexos`.
4. **Tipos de anexo configuráveis.** O `accept` fixo e a lista de tipos do upload devem vir de
   `GET /api/interno/anexos/tipos-aceitos` → `{ tipos: [{ chave, rotulo, extensoes, mime }], tamanhoMaximoMb,
   tamanhoMaximoBytes }` (qualquer usuário logado). Tela de administração (**só `admin`**; o desenvolvedor
   recebe `403`): `GET /api/interno/configuracao-anexos` (traz `catalogo` com os 9 tipos possíveis, `tetoMb` 25
   e a seleção atual), `PUT` com `{ tiposPermitidos: string[], tamanhoMaximoMb: 1..25 }` (os dois campos,
   pelo menos um tipo) e `POST .../restaurar-padrao`. Tipo desabilitado no upload: `422 tipo_nao_permitido`;
   acima do limite: `422 acima_do_maximo`. A mudança vale no próximo upload; anexos já enviados seguem baixáveis.

## Revisão de segurança (2026-12-29)

1. **Usuários:** o `desenvolvedor` recebe `403 proibido` em `PATCH /usuarios/{id}` de outra pessoa,
   em `inativar` e `reativar`. Ele só edita o próprio `nome` e `cargo`. Esconder esses botões para o
   papel `desenvolvedor` (junto de "criar usuário" e "mudar papel").
2. **Build de produção:** o bundle (~580 KB) leva os dados mock (`mock-data`, ex.: `dev@fiorinicomex.com.br`,
   CNPJs fictícios, `PI-994`) e o provedor de autenticação mock. Não há segredo, mas dá para tirar
   do build de produção (importação dinâmica só em desenvolvimento, ou `define` do Vite que elimine o ramo).
   O modo padrão em produção já é `api`.
3. Sem sourcemaps e sem `console` fora de desenvolvimento: manter assim.


## Auditoria do PI (2026-12-29)

Para a tela de logs do PI (hoje placeholder). Contrato completo: `docs/07`, seção 2.10.

- **Rota:** `GET /api/interno/processos/{id}/auditoria`, com sessão; `admin` e `desenvolvedor` podem ler.
  `404 nao_encontrado` se o PI não existe.
- **Parâmetros (todos opcionais):** `acao` (nome exato), `de` e `ate` (`YYYY-MM-DD`, inclusivos, dia de
  Brasília), `limite` (1 a 100, padrão 50), `cursor` (o `proximoCursor` anterior). Parâmetro desconhecido
  ou valor inválido dá `422`.
- **Ordem e paginação:** mais recente primeiro. Para "carregar mais", repita a chamada com
  `cursor=<proximoCursor>` até vir `null`. Não monte nem interprete o cursor.
- **Lista vazia:** é normal (PI sem eventos, ou filtro sem resultado): mostre estado vazio, não erro.
  Eventos anteriores à criação desta coluna foram preenchidos na migração; produtos e fornecedores cotados
  não geram evento.

Exemplo:

```json
{
  "itens": [
    {
      "id": "7b0f6c1e-0a3e-4c52-9d6b-2f6e1a9c4d10",
      "criadoEm": "2026-12-29T14:05:12.481Z",
      "acao": "processo.status_alterado",
      "entidade": "processos",
      "entidadeId": "2a88eaf9-c5e7-416e-ba1a-bc36ab316676",
      "autor": { "id": "c1d2e3f4-0000-4000-8000-000000000001", "nome": "Maria Silva", "papel": "admin" },
      "mudancas": [{ "campo": "status", "antes": "aberto", "depois": "em_transito" }]
    }
  ],
  "proximoCursor": null
}
```

Tipos sugeridos para `domain.ts` (o tipo é do front):

```ts
export interface MudancaAuditoria {
  campo: string
  antes: unknown // null quando não havia valor
  depois: unknown
}
export interface EventoAuditoria {
  id: string
  criadoEm: string // ISO 8601 UTC; formatar em America/Sao_Paulo
  acao: string
  entidade: 'processos' | 'comentarios' | 'anexos'
  entidadeId: string | null
  autor: { id: string; nome: string; papel: PapelUsuario } | null // null = ação do sistema
  mudancas: MudancaAuditoria[]
}
export interface PaginaAuditoria {
  itens: EventoAuditoria[]
  proximoCursor: string | null
}
```

Rótulos em português (use um mapa com fallback para o texto da própria `acao`, porque entram ações novas):

| `acao` | Entidade | Rótulo sugerido |
|---|---|---|
| `processo.criado` | processos | PI criado (`mudancas`: `numero`, `clienteId`) |
| `processo.status_alterado` | processos | Status alterado (`status`) |
| `processo.atualizado` | processos | Dado atualizado (`numeroDi`, `numerarioEnviadoEm`, `numerarioPagoEm`) |
| `numerario.gravado` | processos | Numerário salvo (`invoice`, `cotacaoMoeda`, `tributos`) |
| `numerario.liberado` | processos | Numerário liberado |
| `numerario.liberacao_desfeita` | processos | Liberação do numerário desfeita |
| `numerario.pago` | processos | Numerário pago (`numerarioPagoEm`) |
| `numerario.enviado` | processos | Numerário enviado (`numerarioEnviadoEm`) |
| `numerario.excluido` | processos | Numerário excluído |
| `comentario.visibilidade_alterada` | comentarios | Visibilidade de comentário no portal alterada (`visivelNoPortal`) |
| `anexo.enviado` | anexos | Anexo enviado (`tipoMime`, `tamanhoBytes`) |
| `anexo.visibilidade_alterada` | anexos | Visibilidade de anexo no portal alterada |
| `anexo.excluido` | anexos | Anexo excluído (`tipoMime`, `tamanhoBytes`) |

Notas para a tela:

1. Os eventos de numerário só trazem o estado novo: `antes` vem `null` e `depois` o valor gravado.
   `tributos` (em `numerario.gravado`) é uma lista de `{ descricao, valor }`: renderize como lista, não como texto.
2. `campo` é o nome interno (`camelCase`); traduza os conhecidos e mostre o nome cru para os demais.
3. Nunca vêm texto de comentário, nome de arquivo, e-mail nem IP. O autor é só `{ id, nome, papel }`;
   usuário inativado continua com nome. `autor` pode ser `null` (mostre "Sistema").
4. Mostrar o botão de logs para os dois papéis; não há `403` por papel nesta rota.

## Para o back-end: levantado pelo front (2026-12-30)

Três pontos da implantação, para tratar neste repositório.

1. **CSP do Caddy x estilos injetados (provável, não testado).** `deploy/borda/Caddyfile` usa
   `default-src 'self'` sem `style-src`, o que proíbe elementos `<style>` criados em tempo de
   execução. O Radix os cria no travamento de rolagem de janelas e gavetas (`react-remove-scroll`) e
   nas listas suspensas. Validar contra o build real, com o console aberto, abrindo o drawer do PI,
   um diálogo e um select. Correção provável: `style-src 'self' 'unsafe-inline'`, mantendo o resto.
2. **Publicação do front é manual** (`deploy/app/publicar-front.ps1`). A publicação automática por
   branch no repositório do front ainda não existe.
3. **Texto desatualizado.** `deploy/app/LEIA-ME.md` (seção "Front-end") e o cabeçalho de
   `publicar-front.ps1` ainda falam do login mock. Ele foi removido do front (commit `b712f26`):
   a autenticação real está integrada.
