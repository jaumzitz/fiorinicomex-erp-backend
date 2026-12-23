-- Netuno ERP: número do PI por sequence, 2026-12-25.
-- Migração nova: as anteriores já foram aplicadas e não são editadas.
-- Decisão do usuário (substitui a tabela contadora `pi_contador`): uma sequence do
-- PostgreSQL, mais simples e sem a linha travada a cada insert. Consequência
-- ACEITA: `nextval` não volta atrás, então um INSERT que falha (ou uma transação
-- desfeita) deixa um salto na numeração (PI-7, PI-9). Decisões em
-- docs/04-schema-banco.md (seção "Número do PI").
-- Permissões: `netuno_app` já recebe USAGE e SELECT em toda sequence nova (default
-- privileges da migração inicial), o suficiente para o gatilho (`nextval`). Mudar
-- o valor (`setval`) exigiria UPDATE na sequence; em vez disso a aplicação chama a
-- função abaixo (SECURITY DEFINER, dona = migrador), que só aceita um valor maior
-- que o maior PI existente. Assim `netuno_app` nunca recebe UPDATE na sequence.

-- migrate:up

create sequence pi_numero_seq as bigint
  start with 1 minvalue 1 maxvalue 999999999 no cycle;

-- Continua acima de tudo o que já foi usado (contador antigo e maior PI gravado).
select setval(
  'pi_numero_seq',
  greatest(1, usado),
  usado > 0
)
from (
  select greatest(
    (select ultimo_numero from pi_contador)::bigint,
    (select coalesce(max(substr(numero, 4)::bigint), 0) from processos)
  ) as usado
) u;

create or replace function processos_atribuir_numero()
returns trigger as $$
begin
  -- Sempre "PI-{n}": o que o cliente enviar em `numero` é sobrescrito.
  new.numero := 'PI-' || nextval('public.pi_numero_seq');
  return new;
end;
$$ language plpgsql;

drop table pi_contador;

-- Define o número que o PRÓXIMO PI vai receber. Recusa valor menor ou igual ao maior
-- PI existente (NP001) e fora de 1..999999999 (NP002). O lock em `processos` espera
-- os inserts em andamento terminarem e segura os novos até o fim da transação: o
-- maior número é lido sem corrida. `setval` não é transacional (um rollback depois
-- da chamada não o desfaz). Devolve o valor que era o próximo antes da mudança.
create function definir_proximo_numero_pi(p_proximo bigint)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_maior bigint;
  v_anterior bigint;
begin
  if p_proximo is null or p_proximo < 1 or p_proximo > 999999999 then
    raise exception 'numero_fora_da_faixa' using errcode = 'NP002';
  end if;
  lock table processos in share row exclusive mode;
  select coalesce(max(substr(numero, 4)::bigint), 0) into v_maior from processos;
  if p_proximo <= v_maior then
    raise exception 'abaixo_do_minimo' using errcode = 'NP001';
  end if;
  select case when is_called then last_value + 1 else last_value end
    into v_anterior from pi_numero_seq;
  perform setval('public.pi_numero_seq', p_proximo, false);
  return v_anterior;
end;
$$;

revoke all on function definir_proximo_numero_pi(bigint) from public;
grant execute on function definir_proximo_numero_pi(bigint) to netuno_app;

-- migrate:down

create table pi_contador (
  id boolean primary key default true check (id),
  ultimo_numero integer not null default 0 check (ultimo_numero >= 0)
);

insert into pi_contador (ultimo_numero)
select greatest(
  (select case when is_called then last_value else last_value - 1 end from pi_numero_seq),
  (select coalesce(max(substr(numero, 4)::bigint), 0) from processos)
)::integer;

create or replace function processos_atribuir_numero()
returns trigger as $$
begin
  update pi_contador set ultimo_numero = ultimo_numero + 1
    returning 'PI-' || ultimo_numero into new.numero;
  return new;
end;
$$ language plpgsql;

drop function definir_proximo_numero_pi(bigint);
drop sequence pi_numero_seq;
