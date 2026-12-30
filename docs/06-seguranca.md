# Segurança: autenticação, autorização e comunicação (Fase 2)

Diretrizes para o back-end. Complementa
[08-implantacao-vps.md](08-implantacao-vps.md), que fixa **o quê** (VPS,
autenticação na API, arquivos em disco). Este documento fixa **como**. Status:
**proposta (2026-12-19, adaptada ao VPS em 2026-12-21)**.

## 1. Atores e níveis de acesso

| Ator | Autenticação | Escopo | Escrita |
|---|---|---|---|
| **Operador/admin** (Fiorini) | Conta interna + TOTP | Tudo | Sim |
| **Desenvolvedor** | Conta interna + TOTP, papel próprio | Tudo, inclusive produção (decidido 2026-12-19) | Sim |
| **Cliente (conta do portal)** | Conta do portal (e-mail + senha + TOTP) | PIs da sua `empresa_id`, só campos de portal | Não |
| **Visitante por link** | JWT `{processoId, ver}` + OTP | Um único PI, só campos de portal | Não |
| **Sistema** (API, tarefas) | Usuários do banco e do servidor | Menor privilégio | n/a |

Contas internas e do portal são **separadas**: tabelas, cookies e rotas
próprios. Uma sessão de um lado nunca vale no outro.

### 1.1 Papéis internos (decidido 2026-12-19)

`usuarios.papel`: `admin` ou `desenvolvedor`, lido do banco a cada request.

- `admin`: tudo, inclusive gestão de usuários e preferências.
- `desenvolvedor`: **pode acessar dados de produção**. Como o acesso é amplo,
  as compensações são: MFA obrigatório, **toda ação do desenvolvedor entra na
  auditoria** (seção 7) com o papel registrado, e acesso ao servidor e ao
  banco só por chave SSH individual.
- Não criar mais papéis até haver necessidade. O sistema tem uma pessoa só.

Regra de ouro: **autorização é sempre decidida na API**. Guardas de rota no
React (`/admin/*`, esconder botões) são só UX, nunca controle de acesso.

## 2. Autenticação

Implementada com **Better Auth** dentro da API. Não escrever à mão hash de
senha, sessão ou TOTP.

### 2.1 Contas internas
- Criação **só por admin** (convite). Auto-cadastro desligado. O primeiro
  admin é criado por script no servidor.
- **MFA obrigatório (TOTP)**. SMS não, por causa de SIM swap.
- Senha: mínimo 12 caracteres, sem expiração periódica forçada (NIST 800-63B),
  bloqueio progressivo por tentativas.
- Recuperação por e-mail. Documentar o plano de *break-glass* (o que fazer se
  o único admin perder o TOTP).

### 2.2 Contas do portal
- **Sem auto-cadastro.** A Fiorini convida os contatos da empresa e cria a
  linha em `portal_usuarios` (`auth_id`, `empresa_id`).
- Respostas de login e recuperação não revelam se o e-mail existe.
- **MFA obrigatório** (decidido 2026-12-19), porque o portal expõe dados
  bancários no estágio "Pagamento Disponível". O TOTP é cadastrado no primeiro
  acesso; redefinição via admin.
- Desativar conta = `portal_usuarios.ativo = false` **e** apagar as sessões.

### 2.3 Sessão no navegador
- Sessão no banco, identificada por cookie `__Host-`, `httpOnly`, `Secure`,
  `SameSite`. Nenhum token acessível ao JavaScript e nada em `localStorage`.
- Expiração absoluta e por inatividade (ex.: 7 dias no interno). Logout e
  desativação apagam a sessão, com efeito imediato.
- Escritas verificam o header `Origin` (proteção contra CSRF).
- Mesmo com cookie `httpOnly`, XSS age em nome do usuário: CSP restritiva
  (seção 5) e nada de `dangerouslySetInnerHTML` com dado de usuário.

### 2.4 Link assinado por PI
Escopo de um único PI, somente leitura, sem conta. Regras de acesso:

- **Expiração (decidido 2026-09-27):** 30 dias após `data_encerramento` ou
  depois que o PI virar `cancelado`, avaliada **a cada request** contra o
  banco. O `exp` do JWT é só um teto distante (ex.: 1 ano).
- **Revogação:** o JWT leva `ver`, comparado a `processos.link_token_version`.
  Incrementar a coluna invalida todos os links do PI.

Endurecimentos:

1. **O link carrega um segredo.** Quem tem a URL chega à verificação. Por isso:
   - Token no **fragmento** (`/p/…#t=<jwt>`), que não vai em logs de servidor
     nem em `Referer`. O front lê e envia no header `Authorization`.
   - `Referrer-Policy: no-referrer` e `Cache-Control: no-store`.
2. **Segundo fator por OTP de e-mail (decidido 2026-12-19).** O link sozinho
   **não** dá acesso aos dados:
   1. A API valida o JWT e devolve **somente os e-mails dos contatos ativos da
      empresa, mascarados** (ex.: `j***@fiorini.com.br`). Nada mais do PI.
   2. O usuário escolhe um e-mail. O front envia o **id do contato**, nunca o
      endereço.
   3. A API gera um código de **6 dígitos** (CSPRNG), guarda **só o hash**
      (HMAC) com `processo_id`, `contato_id`, expiração de **5 min**,
      tentativas e `usado_em`, e envia por e-mail.
   4. Confirmado o código, a API emite uma **sessão** de **4 h** de **duração
      absoluta**, escopada àquele PI. É ela, e não o JWT do link, que libera a
      leitura.
   - Limites: **5 tentativas** por código; novo envio com intervalo mínimo de
     **60 s** e teto de **5 envios/hora por PI** e por contato; mesma resposta
     para código errado, expirado ou usado; uso único.
   - Sem contato ativo com e-mail, o link fica inutilizável e a UI avisa o
     admin. Empresa ou contato inativo invalida o OTP em andamento.
   - Dados sensíveis (dados bancários, QR) só aparecem **após** o OTP.
   - Envio pelo SMTP do Google Workspace, com SPF, DKIM e DMARC.
   - Tabela `link_otp`, com limpeza periódica das linhas expiradas.
3. **Assinatura:** HMAC-SHA256 com chave de 256 bits no `.env` do servidor,
   com `kid` para rotação. Verificar `alg` explicitamente (rejeitar `none` e
   troca de algoritmo), `iss`, `aud` e `exp`.
4. **Sem cache** da verificação: revogação e expiração valem na hora.
5. Checar a cada request: `ver`, status do PI, prazo **e empresa ativa**.
6. Rota de leitura separada. O JWT de link **nunca** serve em rota interna nem
   de conta.
7. Registrar acessos por link (PI, hora, IP truncado).

### 2.5 Parâmetros configuráveis (decidido 2026-12-19)

Tela **Administração → Segurança e autenticação** (`/admin/seguranca`).
Persistência na tabela singleton `configuracao_seguranca`, **não** em
`localStorage`.

| Parâmetro | Padrão | Limites (validados no servidor) |
|---|---|---|
| Validade do OTP | 5 min | 1 a 30 min |
| Duração da sessão do link (absoluta) | 4 h | 15 min a 12 h |
| Tentativas por código | 5 | 3 a 10 |
| Intervalo mínimo entre envios | 60 s | 30 s a 10 min |
| Envios de OTP por hora, por PI e por contato | 5 | 1 a 20 |
| Validade do link após encerramento/cancelamento do PI | 30 dias | 1 a 365 dias |

- **A UI nunca é a barreira.** A API valida contra os limites acima, fixos no
  código.
- Toda alteração entra na **auditoria** (quem, valor anterior e novo).
- A API lê a configuração com cache de até 60 s.
- **Não configuráveis na tela** (mudam com deploy): MFA obrigatório, política
  de senha, duração da sessão das contas.

### 2.6 Estado da implementação (Etapa 2, 2026-12-22)

Feito: Better Auth 1.7.31 com e-mail/senha (12 a 128) e TOTP obrigatório, sem
auto-cadastro; cookie `__Host-` `SameSite=Strict`; verificação de `Origin` em toda
escrita; limite por IP e bloqueio progressivo por conta; auditoria dos eventos
`auth.*` (sem e-mail, senha, token ou código); primeiro admin por
`npm run admin:criar`; e-mail de recuperação por SMTP com TLS obrigatório (`docs/08`, 4.1; em
desenvolvimento, arquivo em `tmp/emails` se não houver SMTP).

**Janela de cadastro do TOTP:** a conta nova entra só com a senha e cadastra o
TOTP no primeiro acesso (o front já faz assim). Até esse momento, quem tiver a
senha cadastra o *seu* segundo fator. Por isso: cadastre o TOTP do primeiro
admin logo depois de criar a conta, e use senha longa e única.

**Break-glass:** ver a seção 2.7 (feito na Etapa 3).

**Limitação:** os limites de login ficam em memória (uma instância). Aceito
para um VPS único; se houver mais de uma instância, mover para o banco.

### 2.7 Convite e break-glass (Etapa 3, 2026-12-23)

**Convite** (`POST /interno/usuarios`, só `admin`): a API cria a conta de acesso
sem senha conhecida (a credencial guarda o hash de um valor aleatório que
ninguém viu), a linha em `usuarios` e a auditoria, e envia o e-mail com o link
`{URL_PUBLICA}/redefinir-senha?token=...&convite=1`. O token é o do fluxo de
redefinição do Better Auth (`POST /auth/reset-password`, uso único) com validade
de **7 dias** (a recuperação de senha dura 1 hora). Depois de definir a senha o
convidado entra e cadastra o TOTP no primeiro acesso (mesma janela de cadastro
da seção 2.6). O token só existe no e-mail: nunca em log, resposta ou
auditoria. Se o envio falhar, a conta fica criada e o convidado pode usar
"Esqueci minha senha". Em produção o envio é por SMTP (TLS obrigatório; a falha só gera um código genérico no log, nunca endereço, link ou token); em desenvolvimento, `tmp/emails/` se não houver SMTP configurado.

**Inativar usuário** apaga as sessões na hora, e a API ainda confere `ativo` a
cada requisição. Recusa (`409`) inativar a si mesmo (`auto_inativacao`) e
inativar ou rebaixar o **último administrador ativo** (`ultimo_admin`).

**Break-glass** (o único admin perdeu o TOTP e os códigos de recuperação, ou a
senha): `npm run admin:resgate -- --totp --senha`, executado **no servidor**
por quem tem o `.env` e o banco. Não existe rota HTTP para isso (um teste
confirma). O script pede o e-mail, a nova senha (oculta, 12 a 128 caracteres;
ou `NETUNO_RESGATE_SENHA`) e a confirmação `RESGATAR`; apaga o TOTP e os códigos
de recuperação (`--totp`), troca a senha (`--senha`), **encerra todas as
sessões** da conta e grava `auth.resgate` na auditoria (`usuario_id` nulo,
`origem: script_local`; sem senha, segredo nem e-mail). Depois, reinicie a API
(os limites de tentativa de login ficam em memória) e cadastre o novo TOTP
logo no primeiro login: até lá, quem tiver a senha cadastra o segundo fator.
Se o acesso ao servidor também se perder, o último recurso é a chave SSH e o
banco (docs/08).

## 3. Autorização na API

- **Famílias de rotas separadas:** `/api/interno/*` (sessão interna),
  `/api/portal/*` (sessão do portal) e `/api/link/*` (JWT do link e sessão do
  OTP). O host do portal não expõe `/api/interno`.
- **Papel e empresa vêm da sessão e do banco, nunca do corpo ou da query.** O
  `empresa_id` do portal sai de `portal_usuarios`.
- **Risco principal: IDOR/BOLA**, porque o filtro é no código, sem RLS:
  - Todo acesso do portal passa por um módulo único
    (`buscarProcessosDoCliente` e equivalentes). **Proibido SQL solto em
    handler do portal.**
  - PI de outra empresa responde **404**, não 403.
  - Testes automatizados de isolamento entre empresas (primeira área a ter
    testes).
- **Defesa no banco:** o portal usa o usuário `netuno_portal_leitura`, somente
  leitura e só nas **views** do schema `portal`.
- **Allowlist de resposta:** o portal nunca devolve `ProcessoImportacao`
  inteiro. `visivelNoPortal` é filtrado no servidor (padrão é oculto). Campos
  internos nunca saem.
- **Validação de entrada** em toda rota (Zod). Consultas **sempre
  parametrizadas**.
- **Mass assignment:** escrita aceita lista explícita de campos. `id`,
  `ativo`, `criado_em` e `link_token_version` nunca vêm do cliente.
- IDs e número do PI são gerados pelo servidor.

### 3.1 Superfície pública (exceções declaradas ao "negado por padrão")

Toda rota exige sessão plena; rota pública é exceção marcada no código (`config.publica`) e
listada aqui. Hoje são **apenas**:

| Rota | O que serve | Por quê |
|---|---|---|
| `GET /api/saude` | `{ status, banco }` | verificação de saúde (monitoramento) |
| `/api/auth/*` (login, TOTP, reset) | fluxo de autenticação | precisa funcionar sem sessão |
| `GET /api/publico/identidade/{logo\|icone}` (decidido 2026-12-25) | só os bytes do logo e do ícone da empresa | a tela de login mostra a identidade visual antes do login |

Regras da rota de identidade: só `logo` e `icone` (qualquer outro nome: 404); lê só os dois
caminhos de `empresa_config`, nunca outro dado da empresa (nome, CNPJ e dados bancários
continuam atrás de sessão); imagem já validada no upload (PNG, JPEG ou WebP, sem SVG);
`nosniff` e `Content-Security-Policy: default-src 'none'; sandbox`; sem cookie; só `GET` (`POST` e
`DELETE` de imagem continuam em `/api/interno`, com sessão e Origin). Cache: `public, max-age=31536000,
immutable` quando `?v=` é a versão atual, senão `public, no-cache` com `ETag` (o front pode usar a
URL sem `v` na tela de login). **Fica fora de `/api/interno`** de propósito: o prefixo `/interno` segue
significando "exige sessão", sem exceção, e uma auditoria de rotas públicas olha um prefixo só
(`/api/publico`). Rota desconhecida sob `/api/publico` responde 401 (negado por padrão).

## 4. Protocolos e comunicação

- **TLS 1.2+** em tudo (Caddy, certificados automáticos) e HSTS.
- Front e API na **mesma origem**: CORS não é habilitado.
- **Domínios separados** para ERP e portal, isolando cookies e CSP.
- **Limite de requisições** na API, mais rígido em login, OTP e link. Sem WAF
  no início.
- **Erros** genéricos ao cliente, detalhe só no log, sem stack trace.
- Links em e-mails sem credenciais embutidas, fora o token do link por PI.

## 5. Front-end

Headers enviados pelo Caddy:

- `Content-Security-Policy`: `default-src 'self'`; `frame-ancestors 'none'`;
  `object-src 'none'`. Sem `unsafe-inline` em script.
- `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer` (portal) e `strict-origin-when-cross-origin`
  (interno), `Permissions-Policy` mínimo.
- Variáveis `VITE_*` são **públicas** no bundle. Nenhum segredo.
- `npm audit` no CI e Dependabot.
- Sessão expirada (401): ir ao login e limpar o estado em memória.

## 6. Dados e arquivos

**Anexos**
- Caminho gerado no servidor (`processo_id` e `anexo_id`, UUIDs), em pasta fora do repositório e
  de qualquer pasta servida (`ARMAZENAMENTO_DIR`); o caminho é conferido contra um formato fixo
  antes de tocar o disco (sem `..`, sem caminho absoluto) e o banco tem CHECK do mesmo formato.
  O nome enviado pelo usuário é sanitizado e guardado só no banco.
- Upload com teto rígido de 25 MB e allowlist de tipos (PDF, imagens, planilhas, XML), conferindo
  o conteúdo e não só a extensão. **A allowlist é configurável pelo admin** (decidido 2026-12-25,
  docs/07, seção 2.9), sempre como subconjunto de um **catálogo fechado no código** (cada tipo com
  detector por conteúdo, MIME e inline ou attachment); a configuração só liga e desliga tipos do
  catálogo e baixa o limite de tamanho. Não cria tipo, não desliga a validação pelo conteúdo e não
  libera SVG, HTML, executável, ZIP genérico nem documento com macro (não estão no catálogo; o banco
  também tem CHECK com as chaves). Só `admin` lê e altera; a mudança é auditada e vale já no próximo upload.
- Download só depois de checar o acesso ao PI (e `visivelNoPortal` no portal),
  com `Content-Disposition: attachment` para tipos não-imagem, `X-Content-Type-Options: nosniff`
  e `Content-Security-Policy: default-src 'none'; sandbox` em toda resposta de arquivo.
- Planilhas e documentos com macro (`vbaProject.bin`), SVG, HTML e executáveis são recusados; o tipo
  vem dos primeiros bytes (e da lista de entradas do ZIP), nunca do `Content-Type` nem da extensão.
- Upload em streaming para um temporário, com rename atômico só depois do INSERT; auditoria sem
  nome de arquivo (implementado na Etapa 4, docs/07, seção 2.8). Sem antivírus no início (docs/08, 5).
- Logo e ícone: PNG, JPG ou WebP. SVG rejeitado (pode carregar script).

**Banco e segredos**
- Segredos no `.env` do servidor (`chmod 600`) e num gerenciador de senhas,
  nunca no git.
- Um usuário de banco por função (migração, aplicação, portal).
- Backup: por enquanto o da Hostinger, com os riscos em 08, seção 7. Testar a
  restauração.

**LGPD** — o sistema guarda dados de pessoas físicas e dados bancários de
empresa.
- Base legal e finalidade: execução do serviço aduaneiro. Registrar isso.
- *Soft delete* **não atende pedido de eliminação** de titular. Prever rotina
  de anonimização de `contatos`, `portal_usuarios` e `comentarios`.
- **Retenção: 5 anos (inicial, decidido 2026-12-19)** a partir de
  `data_encerramento` ou do cancelamento, para PI, anexos, numerários e
  auditoria; depois, anonimizar ou excluir. OTPs e logs de acesso por link têm
  retenção bem menor (ex.: 90 dias).
- Sem dados pessoais em logs de aplicação.

## 7. Auditoria e monitoramento

- `Comentario.autor` hoje é texto livre. Com auth real vira `usuario_id`.
- Leitura: `GET /interno/processos/{id}/auditoria` (admin e desenvolvedor; `docs/07`, seção 2.10). A coluna
  `processo_id` liga ao PI os eventos dele e das entidades filhas. A resposta omite IP e e-mail, devolve só
  `{ id, nome, papel }` do autor e filtra chaves sensíveis de `valor_anterior`/`valor_novo` na leitura.
- Tabela **auditoria** append-only para escritas sensíveis: status do PI,
  numerário, dados bancários, geração e revogação de link, usuários e
  visibilidade no portal.
- Logs com retenção definida (ex.: 90 dias), sem token nem senha.
- Alertas: disponibilidade, falha de backup, disco, picos de 401/403.
- Conta Hostinger com 2FA.

## 8. Pendências

Decididas: desenvolvedor com acesso a produção; link com OTP por e-mail
mascarado; MFA obrigatório no portal; retenção de 5 anos; TOTP; sem WAF no
início.

**Revisão de segurança (2026-12-29).** Corrigido: inativar, reativar e editar
outra pessoa passaram a exigir `admin`; o log de erro 500 não grava mais
`message`, `detail` nem `where` do `pg` (`serializarErro` em `src/app.ts`).
Abertos:

- **Decidir** quem pode alterar `empresa-config` (inclui dados bancários que vão
  no numerário) e `configuracao-seguranca`: hoje `admin` e `desenvolvedor`.
- **Node.js**: o ambiente local roda 22.14.0, anterior a várias correções de
  segurança de 2026 (Brotli, HTTP/2, `dns`). Usar a última 22.x LTS no
  Dockerfile e local; `engines` pede só `>=22`.
- **Caddy** (Etapa 5): HSTS, limite de requisições nas rotas `/interno` e em
  `/api/publico/identidade/*` (consulta o banco a cada pedido, sem sessão).
- Bloqueio por conta no login permite travar o admin por até 60 min errando a
  senha de propósito; limites em memória zeram ao reiniciar.
- Manter as dependências em dia (`npm audit` em cada entrega): em 2026 houve
  advisories de `better-auth`, `@fastify/multipart` e `kysely`; as versões
  instaladas já têm as correções.

Falta implementar: role de **escrita** para o
fluxo do OTP (`netuno_portal_leitura` só lê), job de
`limpar_link_efemeros()`, expurgo após 5 anos, limite de requisições nas
rotas `/interno` (hoje só o login tem; Caddy ou plugin, Etapa 5),
`buscarProcessosDoCliente` e DTOs do portal.

Em aberto: confirmar o prazo legal mínimo de retenção com contador ou
jurídico.
