-- Netuno ERP — tabelas do Better Auth (2026-12-22, Etapa 2)
-- Contas internas: e-mail + senha + TOTP. As contas do portal ficam para a
-- etapa do portal (cookies e tabelas próprios, docs/06 seção 1).
--
-- Nomes em português e snake_case: a API acessa pelo Kysely com
-- CamelCasePlugin, e o Better Auth recebe `modelName` (`authUsuario` ->
-- `auth_usuario`). Os campos seguem o esquema do Better Auth 1.7 com o plugin
-- twoFactor; conferir em src/auth/auth.ts se a versão mudar.
--
-- `auth_usuario` guarda só credencial e estado de autenticação. O usuário do
-- negócio (nome, cargo, papel, ativo) é `usuarios`, ligado por `usuarios.auth_id`.
-- Permissões: netuno_app recebe SELECT/INSERT/UPDATE/DELETE por default
-- privileges (migração inicial); nenhuma tabela aqui é lida pelo portal.

-- migrate:up

create table auth_usuario (
  id text primary key,
  name text not null,
  email text not null,
  email_verified boolean not null default false,
  image text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  two_factor_enabled boolean not null default false
);

-- E-mail único sem diferenciar maiúsculas (o Better Auth grava em minúsculas).
create unique index auth_usuario_email_unico_idx on auth_usuario(lower(email));

create table auth_sessao (
  id text primary key,
  expires_at timestamptz not null,
  -- Valor do cookie (assinado). Quem lê o banco não deve poder usá-lo: o
  -- banco nunca é exposto e o backup é protegido (docs/08).
  token text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ip_address text,
  user_agent text,
  user_id text not null references auth_usuario(id) on delete cascade
);

create index auth_sessao_user_id_idx on auth_sessao(user_id);
create index auth_sessao_expires_at_idx on auth_sessao(expires_at);

-- Credencial (provider_id = 'credential'): `password` guarda o hash scrypt.
create table auth_conta (
  id text primary key,
  account_id text not null,
  provider_id text not null,
  user_id text not null references auth_usuario(id) on delete cascade,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index auth_conta_user_id_idx on auth_conta(user_id);

-- Tokens de redefinição de senha, etapa pendente do segundo fator e
-- contadores de tentativas do 2FA.
create table auth_verificacao (
  id text primary key,
  identifier text not null,
  value text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index auth_verificacao_identifier_idx on auth_verificacao(identifier);
create index auth_verificacao_expires_at_idx on auth_verificacao(expires_at);

-- TOTP: `secret` e `backup_codes` são gravados cifrados pelo Better Auth.
create table auth_dois_fatores (
  id text primary key,
  secret text not null,
  backup_codes text not null,
  user_id text not null references auth_usuario(id) on delete cascade,
  -- false enquanto o primeiro código não foi confirmado.
  verified boolean not null default true,
  failed_verification_count integer not null default 0,
  locked_until timestamptz
);

create index auth_dois_fatores_user_id_idx on auth_dois_fatores(user_id);
create index auth_dois_fatores_secret_idx on auth_dois_fatores(secret);

-- Vínculo do usuário do negócio com a conta de autenticação.
alter table usuarios
  add constraint usuarios_auth_id_fkey
  foreign key (auth_id) references auth_usuario(id) on delete set null;

-- migrate:down

alter table usuarios drop constraint usuarios_auth_id_fkey;
drop table auth_dois_fatores;
drop table auth_verificacao;
drop table auth_conta;
drop table auth_sessao;
drop table auth_usuario;
