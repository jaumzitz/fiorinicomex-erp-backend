-- Netuno ERP: auditoria consultável por PI, 2026-12-29.
-- Migração nova: as anteriores já foram aplicadas e não são editadas.
-- `processo_id` liga ao PI os eventos do próprio PI e de entidades filhas
-- (comentários, anexos), para `GET /interno/processos/{id}/auditoria`.
-- Sem FK: a auditoria é append-only e sobrevive à remoção real do PI.
-- Permissões inalteradas: `netuno_app` segue só com INSERT e SELECT.

-- migrate:up

alter table auditoria add column processo_id uuid;

-- Preenche o histórico. O trigger append-only impede UPDATE até para o dono,
-- então é desligado só durante este preenchimento, dentro da migração.
alter table auditoria disable trigger auditoria_sem_update_delete;

update auditoria set processo_id = entidade_id
 where entidade = 'processos' and entidade_id is not null and acao like any (array['processo.%', 'numerario.%']);

update auditoria
   set processo_id = coalesce(valor_novo ->> 'processoId', valor_anterior ->> 'processoId')::uuid
 where entidade in ('comentarios', 'anexos')
   and coalesce(valor_novo ->> 'processoId', valor_anterior ->> 'processoId')
       ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

alter table auditoria enable trigger auditoria_sem_update_delete;

create index auditoria_processo_idx on auditoria(processo_id, criado_em desc, id desc)
  where processo_id is not null;

-- migrate:down

drop index auditoria_processo_idx;
alter table auditoria drop column processo_id;
