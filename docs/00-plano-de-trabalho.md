# Plano de trabalho

Uma etapa por vez. Cada uma termina com verificação e relato ao usuário.

## Etapa 1: esqueleto e banco

**Status (2026-12-22):** código, scripts e migrações prontos; falta o usuário
rodar `scripts/preparar-banco.ps1` e `npm run db:migrate` (ver README).

**Entrega**
1. Projeto Node + TypeScript + Fastify, com `dev`, `build`, `start`,
   `typecheck`, `test`, `db:migrate`; `.env.example`; lockfile.
2. Script de preparação do banco local, **que o usuário executa** com o
   superusuário (o `psql` pede a senha): roles `netuno_migrador` (dono do
   schema), `netuno_app` (sem DDL) e `netuno_portal_leitura`; bancos
   `netuno_dev` e `netuno_test`. As senhas vão para o `.env`, que o usuário
   preenche.
3. Migrações de `db/migrations/` adaptadas ao dbmate e aplicadas no
   PostgreSQL 17, do zero.
4. `GET /api/saude` (inclui o banco).

**Pontos a conferir nas migrações** (nunca rodaram)
- Faltam os marcadores `-- migrate:up` do dbmate.
- A criação de role dentro da migração exige `CREATEROLE`; mover para o
  script de preparação.
- Permissões de `netuno_app` (inclusive em tabelas futuras); em `auditoria`,
  só `INSERT` e `SELECT`.
- CNPJ não tem restrição de unicidade no banco (a API local recusava
  duplicado).
- Comparar coluna a coluna com `referencia/front/domain.ts`.
- **Número do PI:** [DECIDIDO 2026-12-25] sequence `pi_numero_seq` (saltos após
  falhas são aceitos). `proximoNumeroPi` e o valor inicial em produção passam por
  `definir_proximo_numero_pi` (nunca abaixo do maior já usado):
  `npm run pi:definir-proximo -- <n>` ou `PATCH /interno/preferencias`.

**Pronto quando:** banco criado do zero pelos scripts, `/api/saude` responde
e há um teste que aplica as migrações num banco vazio.

## Etapa 2: autenticação

**Status (2026-12-22):** implementada e testada (ver `docs/06`, seção 2.6, e
`docs/07`, seção 2.1). Falta o usuário definir `BETTER_AUTH_SECRET` no `.env`,
rodar `npm run db:migrate` (já aplicada em dev e teste) e criar o admin com
`npm run admin:criar`. Convite de usuários e o reset de TOTP (break-glass)
foram feitos na Etapa 3, com a gestão de usuários.

Better Auth com e-mail e senha + TOTP obrigatório, sem auto-cadastro; script
que cria o primeiro administrador; `GET /api/interno/eu`; verificação de
`Origin`; limite de tentativas; auditoria. Em desenvolvimento, o e-mail de
recuperação é gravado em pasta ignorada pelo git (nunca no log). Acrescentar
as tabelas do Better Auth às migrações.

O front já tem as telas: ver `referencia/front/provedor-api.ts` e
`docs/07`, seção 2.1. As rotas lá são **supostas**: confira na versão
instalada e registre as diferenças em `docs/pendencias-front.md`.

**Pronto quando:** testes cobrem o fluxo completo e as recusas.

## Etapa 3: cadastros e processos (`/api/interno`)

**Status (2026-12-23):** implementada e testada: processos (cotados, produtos,
comentários), numerário, empresas e contatos, catálogo de tributos, usuários
com convite, preferências, dados da empresa e configuração de segurança;
`npm run seed:demo` e `npm run admin:resgate` (break-glass). Anexos e imagens
da empresa ficaram para a Etapa 4 (feita). Decisões e diferenças em relação à
proposta: `docs/07`, seção 2.7. Migração nova: `20261223000000`.

Portar as rotas de `referencia/api-sqlite/src/api/` para PostgreSQL, seguindo
`docs/09-integracao-front.md`, com os testes correspondentes e dados de
demonstração (a partir de `referencia/front/mock-data.ts`, só em
desenvolvimento).

**Pronto quando:** toda mutação que o front faz tem rota testada.

## Etapa 4: anexos e identidade

**Status (2026-12-24):** implementada e testada: upload (multipart em streaming), download,
renomear, visibilidade e exclusão de anexos; logo e ícone da empresa. Decisões e rotas:
`docs/07`, seção 2.8. Migração nova: `20261224000000`. Fora: download pelo portal/link do PI
(entra com o portal), antivírus e cota de disco.

Upload e download pela API (`docs/08`, seção 5), logo e ícone.

## Etapa 5: implantação

**Antes do deploy (feito em 2026-12-29):** envio de e-mail por SMTP (Google Workspace) para convite e
recuperação de senha (`docs/08`, 4.1; a produção não inicia sem SMTP).
Configuração por variáveis de ambiente, sem link nem token no log.

Depois que o VPS for contratado: `deploy/` (compose, Caddyfile, backup),
GitHub Actions, DNS de `netuno.fiorinicomex.com.br` (`docs/08`). Antes de
dados reais, rever a política de backup (seção 7).

## Depois

Numerário em PDF, e-mails, portal do cliente e link com OTP.
