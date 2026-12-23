# CLAUDE.md

Orientações para agentes trabalhando neste repositório.

## O que é

**Back-end do Netuno ERP** (codinome provisório), ERP de processos de
importação da **Fiorini Comex**, despachante aduaneira operada por uma pessoa
só. Entidade central: o **PI (Processo de Importação)**.

API REST + PostgreSQL, a ser implantada em um VPS Hostinger (ainda não
contratado). O front-end (React) fica em outro repositório,
`../fiorinicomex-erp-frontend-claude`, e hoje roda sobre dados mockados.

**Estado:** Etapas 1 a 4 prontas (esqueleto e banco, autenticação, cadastros e
processos em `/api/interno`, anexos e identidade da empresa). Falta a Etapa 5
(implantação), que depende de contratar o VPS. Repositório remoto:
`https://github.com/jaumzitz/fiorinicomex-erp-backend`. Comandos e passos de
banco: `README.md`. Pendências do front: `docs/pendencias-front.md`.

Comece por `docs/00-plano-de-trabalho.md`.

## Stack decidida

Node LTS + TypeScript + **Fastify**, validação com **Zod**, acesso a dados com
**Kysely**, **PostgreSQL** (local na v19; confira a versão de produção em
`docs/08`), **Better Auth** (sessão no banco + TOTP),
migrações em SQL puro com **dbmate**, testes com `node:test`. Em produção,
Docker Compose + Caddy. **Desenvolvimento local: PostgreSQL instalado no
Windows, sem Docker.**

Não usar Kubernetes, Keycloak, MinIO, Redis nem ORM com schema próprio.

## Estrutura

```
src/           API (Fastify), auth, armazenamento de arquivos
scripts/       admin:criar, admin:resgate, seed:demo, preparar-banco
db/migrations/ schema, fonte de verdade
test/          testes contra um banco de teste
deploy/        compose, Caddyfile, scripts (etapa de deploy)
docs/          domínio, schema, segurança, contrato, plano
referencia/    material de consulta: não importar, compilar nem publicar
```

## Documentação

- `docs/00-plano-de-trabalho.md`: etapas e critérios de pronto
- `docs/01-dominio-negocio.md`: glossário e fluxos
- `docs/03-modelo-dominio.md`: entidades e campos
- `docs/04-schema-banco.md`: schema PostgreSQL
- `docs/06-seguranca.md`: autenticação, autorização, LGPD
- `docs/07-contrato-api.md`: contrato REST
- `docs/08-implantacao-vps.md`: servidor, banco, backup, deploy
- `docs/09-integracao-front.md`: o que o front espera da API
- `docs/fiorini-comex-contexto.md`: requisitos originais do cliente

Mudou schema, rota ou regra? Atualize o documento na mesma leva.

**Os documentos foram copiados do front em 2026-12-22.** Este repositório
passa a ser a fonte de verdade de schema, contrato, segurança e implantação.
`docs/01`, `03` e os tipos do front continuam sendo do front.

## Convenções

- **Domínio em português** (`processos`, `numerario`, `visivelNoPortal`):
  `camelCase` no JSON, `snake_case` no banco. Não traduza para inglês.
- Datas `YYYY-MM-DD`; instantes em ISO 8601 UTC. Regras que dependem de "hoje"
  usam `America/Sao_Paulo`.
- Número do PI é sempre `"PI-{n}"` no banco, gerado por uma **sequence** do
  PostgreSQL (aceita saltos); o separador é só de exibição no front. O valor
  inicial em produção é definido pelo usuário.
- Soft delete via `ativo` para empresas, contatos, comentários, usuários e
  catálogo de tributos. Exclusão real só para produtos, anexos e itens de
  tributo.
- Dinheiro e quantidade em `numeric`, nunca ponto flutuante no cálculo do
  banco.

## Segurança (não negociável)

- SQL sempre parametrizado; toda entrada validada; lista explícita de campos.
- `id`, número do PI, autor e datas de auditoria vêm do servidor, nunca do
  corpo da requisição. Papel e empresa vêm da sessão.
- Nada de senha, token, segredo TOTP, corpo de requisição ou dado pessoal em
  log ou mensagem de erro.
- Anexos ficam em disco fora do repositório (`ARMAZENAMENTO_DIR`); o tipo é
  decidido pelo conteúdo, nunca pela extensão. Os tipos aceitos são
  configuráveis pelo admin, só dentro de um catálogo fechado no código.
- Segredos em `.env` (ignorado pelo git). Nunca peça senha no chat nem
  imprima o conteúdo do `.env`.
- O banco nunca é exposto à internet.

## Relação com o front

- O tipo de referência é `referencia/front/domain.ts` (cópia). Se precisar
  mudar o modelo, **não edite o front**: registre em
  `docs/pendencias-front.md` e avise o usuário.
- Mudanças necessárias no front (proxy do Vite, ajustes de tela) vão para o
  mesmo arquivo.

## Git

Branch de trabalho: `develop`, remoto `origin`. Commit e push só quando o
usuário pedir.
Comunique-se em português do Brasil.

## Fora de escopo por enquanto

Portal do cliente, link por PI com OTP, numerário em PDF e e-mails além de
convite e recuperação de senha. Só entram se o usuário pedir.
