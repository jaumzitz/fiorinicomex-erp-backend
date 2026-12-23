# Pendências para o front

Registro de mudanças que o back-end precisa que o front faça (o front não é
editado a partir deste repositório).

## Etapa 1 (2026-12-22)

- Nenhuma mudança exigida ainda. `GET /api/saude` responde
  `{ "status": "ok", "banco": "ok" }` (200) ou
  `{ "status": "erro", "banco": "indisponivel" }` (503).
- Para as próximas etapas, o Vite precisará de proxy de `/api` para
  `http://127.0.0.1:3000` (mesma origem, cookie `httpOnly`).
- **Número do PI** (depende da escolha do usuário entre contador e sequence):
  não muda o contrato; `proximoNumeroPi` segue em `PUT/PATCH
  /interno/preferencias`.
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
   PI, `GET .../auditoria`, versão esperada no `PATCH` e `Idempotency-Key`.

## Etapa 4: anexos e imagens da empresa (2026-12-24)

Rotas e regras em `docs/07`, seção 2.8. O que o front precisa fazer ou saber:

1. **Upload**: `POST /api/interno/processos/{id}/anexos` com `FormData` e **um** campo
   `arquivo` (nenhum campo extra: `visivelNoPortal` não vai no upload; depois use o `PATCH`).
   Um arquivo por requisição; vários arquivos = várias chamadas em sequência (cada resposta é o
   PI completo, a última tem todos). **Não defina `Content-Type`** (o navegador coloca o
   `boundary`). Idem para `POST /api/interno/empresa-config/imagens/{logo|icone}`, campo `arquivo`.
2. **A resposta é o PI completo**, não o `Anexo` nem `204` (como produtos e comentários): `POST`
   `201`, `PATCH` e `DELETE` `200`. Se o front preferir `Anexo`/`204` como em `docs/07`, 2.2,
   é uma troca de uma linha na API.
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
   `/api/interno/empresa-config/imagens/logo?v=<uuid>`; usar direto em `<img src>`. Cada upload muda
   o `v` (cache). `DELETE` devolve a `EmpresaConfig` sem a URL. **A rota exige sessão**: a tela de login
   não consegue mostrar o logo da empresa. Se isso for necessário, é uma exceção pública a decidir.
7. O proxy do Vite precisa repassar `multipart/form-data` sem alterar o corpo (o padrão já faz).
   Limite de 25 MB no corpo; em produção o Caddy também precisa aceitar (padrão sem limite).
