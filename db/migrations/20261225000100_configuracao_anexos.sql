-- Netuno ERP: tipos de anexo configuráveis pela administração, 2026-12-25.
-- Migração nova: as anteriores já foram aplicadas e não são editadas.
-- A lista de tipos ACEITOS é escolhida pelo admin, mas sempre dentro de um catálogo
-- fechado no código (src/armazenamento/tipos.ts); a validação pelo conteúdo do
-- arquivo continua obrigatória e não é configurável. O CHECK abaixo repete as chaves
-- do catálogo: um tipo novo no código exige migração que amplie este CHECK.
-- Permissões: tabela do migrador, DML para `netuno_app` por default privileges.

-- migrate:up

create table configuracao_anexos (
  id boolean primary key default true check (id),
  -- Chaves do catálogo (`ChaveTipo`). Padrão = a lista da Etapa 4.
  tipos_permitidos text[] not null
    default array['pdf','png','jpeg','webp','xlsx','docx','xls','csv','xml']
    constraint configuracao_anexos_tipos_check
    check (
      cardinality(tipos_permitidos) between 1 and 9
      and tipos_permitidos <@ array['pdf','png','jpeg','webp','xlsx','docx','xls','csv','xml']::text[]
    ),
  -- Teto rígido de 25 MB (também no código); o admin só pode baixar.
  tamanho_maximo_mb integer not null default 25
    constraint configuracao_anexos_tamanho_check check (tamanho_maximo_mb between 1 and 25),
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid references usuarios(id) on delete set null
);

insert into configuracao_anexos default values;

create trigger configuracao_anexos_set_atualizado_em
  before update on configuracao_anexos
  for each row execute function set_atualizado_em();

-- migrate:down

drop table configuracao_anexos;
