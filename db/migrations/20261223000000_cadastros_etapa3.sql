-- Netuno ERP: ajustes de schema da Etapa 3 (cadastros e processos), 2026-12-23.
-- Migração nova: as anteriores já foram aplicadas e não são editadas.
-- Decisões em docs/04-schema-banco.md (seção "Etapa 3").

-- migrate:up

-- 1. Ordem estável das listas que o front mostra na ordem em que o usuário as
--    montou (sem isto o Postgres devolve em ordem indefinida depois de um UPDATE).
alter table contatos_empresa add column ordem integer not null default 0;
alter table processo_produtos add column ordem integer not null default 0;
alter table numerario_tributos add column ordem integer not null default 0;
alter table processo_fornecedores_cotados add column ordem integer not null default 0;

-- Catálogo de tributos: ordem de cadastro. A coluna de identidade numera as
-- linhas que já existem na ordem física (os seis itens padrão) e as novas em
-- sequência; o INSERT da aplicação não precisa de privilégio na sequence.
alter table tributos_catalogo add column ordem integer generated always as identity;

-- 2. CNPJ único, comparando só os caracteres significativos (sem pontuação e
--    sem diferenciar maiúsculas: o CNPJ alfanumérico de 2026 tem letras). A API
--    confere antes e responde 409 `cnpj_duplicado`; o índice é a garantia
--    contra duas requisições simultâneas. Empresa inativa também conta.
create unique index empresas_cnpj_normalizado_unico_idx
  on empresas ((upper(regexp_replace(cnpj, '[\s./-]', '', 'g'))))
  where cnpj is not null and cnpj <> '';

-- 3. O CHECK de identificação (cnpj x tax_id conforme `estrangeira`) saiu: o
--    contrato diz que CNPJ, taxId e país são opcionais mesmo conforme
--    `estrangeira` (empresa em elaboração, ou trocada de brasileira para
--    estrangeira com o outro documento ainda preenchido). A validação do
--    formato fica na API.
alter table empresas drop constraint empresas_identificacao_check;

-- 4. `empresa_config` precisa existir: a API só faz UPDATE (singleton).
insert into empresa_config (nome, razao_social)
select '', ''
where not exists (select from empresa_config);

-- migrate:down

delete from empresa_config where nome = '' and razao_social = '' and cnpj is null;
alter table empresas
  add constraint empresas_identificacao_check check (
    (estrangeira = false and cnpj is not null)
    or (estrangeira = true and tax_id is not null)
    or (cnpj is null and tax_id is null)
  );
drop index empresas_cnpj_normalizado_unico_idx;
alter table tributos_catalogo drop column ordem;
alter table processo_fornecedores_cotados drop column ordem;
alter table numerario_tributos drop column ordem;
alter table processo_produtos drop column ordem;
alter table contatos_empresa drop column ordem;
