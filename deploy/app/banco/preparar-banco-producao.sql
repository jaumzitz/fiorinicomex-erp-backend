-- Preparação do PostgreSQL de PRODUÇÃO (container). Roda uma única vez, na
-- criação do volume, pelo 10-preparar.sh (docker-entrypoint-initdb.d), como
-- superusuário. Equivale a db/preparacao/preparar-banco.sql, mas cria só o
-- banco de produção (sem banco de teste). Senhas vêm do ambiente do container.
\set ON_ERROR_STOP on

\set db netuno
\getenv db DB_NOME
\getenv senha_migrador NETUNO_MIGRADOR_SENHA
\getenv senha_app NETUNO_APP_SENHA
\getenv senha_portal NETUNO_PORTAL_SENHA

select (coalesce(:'senha_migrador', '') = ''
     or coalesce(:'senha_app', '') = ''
     or coalesce(:'senha_portal', '') = '') as faltou_senha \gset
\if :faltou_senha
  \echo 'ERRO: defina as tres senhas das roles no .env do servidor.'
  \quit
\endif

select format('create role %I', r) from (values ('netuno_migrador'), ('netuno_app'), ('netuno_portal_leitura')) v(r)
 where not exists (select from pg_roles where rolname = r) \gexec

alter role netuno_migrador with login nosuperuser nocreatedb nocreaterole nobypassrls password :'senha_migrador';
alter role netuno_app with login nosuperuser nocreatedb nocreaterole nobypassrls password :'senha_app';
alter role netuno_portal_leitura with login nosuperuser nocreatedb nocreaterole nobypassrls password :'senha_portal';
alter role netuno_portal_leitura set default_transaction_read_only = on;

select format('create database %I owner netuno_migrador', :'db')
 where not exists (select from pg_database where datname = :'db') \gexec

\c :"db"
revoke all on database :"db" from public;
grant connect on database :"db" to netuno_migrador, netuno_app, netuno_portal_leitura;
alter schema public owner to netuno_migrador;

\echo 'Banco de producao preparado. Proximo passo: migracoes (deploy.sh).'
