-- Netuno ERP: arquivos da Etapa 4 (anexos, logo e ícone), 2026-12-24.
-- Migração nova: as anteriores já foram aplicadas e não são editadas.
-- Decisões em docs/04-schema-banco.md (seção "Etapa 4").
-- Permissões: as tabelas já pertencem ao `netuno_migrador` e o `netuno_app`
-- recebe SELECT/INSERT/UPDATE/DELETE por default privileges (migração inicial);
-- nada de novo a conceder. As views `portal.*` não mudam (a de anexos já expõe
-- `storage_path`, e a de dados de pagamento não toca nas colunas das imagens).

-- migrate:up

-- 1. Logo e ícone: o banco guarda o caminho do arquivo (relativo à raiz do
--    armazenamento) e o tipo, nunca uma URL. A URL é montada pela API.
alter table empresa_config rename column logo_horizontal_url to logo_horizontal_caminho;
alter table empresa_config rename column icone_url to icone_caminho;
alter table empresa_config
  add column logo_horizontal_tipo_mime text,
  add column icone_tipo_mime text;

-- Caminho e tipo andam juntos; o formato do caminho é o que a API gera
-- (`empresa/{logo|icone}-{uuid}`), o que barra `..` e caminho absoluto mesmo
-- que um bug futuro tente gravar outra coisa.
alter table empresa_config
  add constraint empresa_config_logo_check check (
    (logo_horizontal_caminho is null) = (logo_horizontal_tipo_mime is null)
    and (logo_horizontal_caminho is null
      or logo_horizontal_caminho ~ '^empresa/logo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  ),
  add constraint empresa_config_icone_check check (
    (icone_caminho is null) = (icone_tipo_mime is null)
    and (icone_caminho is null
      or icone_caminho ~ '^empresa/icone-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  );

-- 2. Anexos: `storage_path` é sempre `{processo_id}/{anexo_id}` (UUIDs gerados
--    pelo servidor), relativo à raiz do armazenamento. Linhas sem arquivo
--    (legado do mock) ficam com NULL.
alter table anexos
  add constraint anexos_storage_path_check check (
    storage_path is null
    or storage_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

-- migrate:down

alter table anexos drop constraint anexos_storage_path_check;
alter table empresa_config
  drop constraint empresa_config_icone_check,
  drop constraint empresa_config_logo_check,
  drop column icone_tipo_mime,
  drop column logo_horizontal_tipo_mime;
alter table empresa_config rename column icone_caminho to icone_url;
alter table empresa_config rename column logo_horizontal_caminho to logo_horizontal_url;
