-- Preparação do PostgreSQL local (executar UMA vez, como superusuário).
-- Não use este arquivo direto: rode scripts/preparar-banco.ps1, que lê as
-- senhas do .env e as entrega por variável de ambiente (nunca na linha de
-- comando). É idempotente: pode rodar de novo (por exemplo, para trocar uma
-- senha no .env e aplicar).
--
-- Cria as roles netuno_migrador (dona dos bancos e do schema; só o passo de
-- migração usa), netuno_app (DML, sem DDL) e netuno_portal_leitura (somente
-- leitura, só as views do schema portal), e os bancos netuno_dev e netuno_test.
-- Tabelas, permissões de tabela e views vêm das migrações (db/migrations).

\set ON_ERROR_STOP on

\set db_dev netuno_dev
\set db_teste netuno_test
\getenv db_dev DB_NOME
\getenv db_teste DB_NOME_TESTE
\getenv senha_migrador NETUNO_MIGRADOR_SENHA
\getenv senha_app NETUNO_APP_SENHA
\getenv senha_portal NETUNO_PORTAL_SENHA

-- Recusa senha ausente ou vazia (sem imprimir valor algum).
select (coalesce(:'senha_migrador', '') = ''
     or coalesce(:'senha_app', '') = ''
     or coalesce(:'senha_portal', '') = '') as faltou_senha \gset
\if :faltou_senha
  \echo 'ERRO: defina NETUNO_MIGRADOR_SENHA, NETUNO_APP_SENHA e NETUNO_PORTAL_SENHA no .env.'
  \quit
\endif

-- Roles ------------------------------------------------------------------

select format('create role %I', r) from (values ('netuno_migrador'), ('netuno_app'), ('netuno_portal_leitura')) v(r)
 where not exists (select from pg_roles where rolname = r) \gexec

alter role netuno_migrador with login nosuperuser nocreatedb nocreaterole nobypassrls password :'senha_migrador';
alter role netuno_app with login nosuperuser nocreatedb nocreaterole nobypassrls password :'senha_app';
alter role netuno_portal_leitura with login nosuperuser nocreatedb nocreaterole nobypassrls password :'senha_portal';

-- A role do portal só lê (defesa em profundidade, docs/06 seção 3).
alter role netuno_portal_leitura set default_transaction_read_only = on;

-- Bancos -----------------------------------------------------------------

select format('create database %I owner netuno_migrador', n) from (values (:'db_dev'), (:'db_teste')) v(n)
 where not exists (select from pg_database where datname = n) \gexec

-- Em cada banco: só as roles do projeto conectam e o migrador é dono do
-- schema public.
\c :"db_dev"
revoke all on database :"db_dev" from public;
grant connect on database :"db_dev" to netuno_migrador, netuno_app, netuno_portal_leitura;
alter schema public owner to netuno_migrador;

\c :"db_teste"
revoke all on database :"db_teste" from public;
grant connect on database :"db_teste" to netuno_migrador, netuno_app, netuno_portal_leitura;
alter schema public owner to netuno_migrador;

\echo 'Pronto. Proximo passo: npm run db:migrate (e npm run db:migrate -- teste).'
