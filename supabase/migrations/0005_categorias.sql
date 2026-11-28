-- Categorías de webs (apuestas y adultos) y +10 minutos semanales.
-- Las categorías no necesitan tablas nuevas: son identificadores 'special' (cat_gambling, cat_adult) que la
-- extensión y el móvil asignan a una web cuando su dominio está en la lista pública correspondiente.
-- Por privacidad, el dominio concreto de esas webs nunca se envía: solo la categoría.

alter table public.limits
  add column allow_weekly_extra boolean not null default false,
  add column weekly_extra_from date;            -- desde qué día vale el +10 semanal (null = ya)

-- +10 semanal: como mucho una fila por usuario y semana (lunes a domingo, Europe/Madrid), en total.
create table public.weekly_extras (
  user_id uuid not null references auth.users (id) on delete cascade,
  week_start date not null,
  day date not null,
  limit_id uuid not null references public.limits (id) on delete cascade,
  device text not null,
  seconds integer not null default 600,
  created_at timestamptz not null default now(),
  primary key (user_id, week_start)
);
alter table public.weekly_extras enable row level security;
create policy own_select on public.weekly_extras for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.weekly_extras from anon, authenticated;
grant select on public.weekly_extras to authenticated;

-- ---------------------------------------------------------------- estado

create or replace function public.get_state() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  u uuid := public._require_user();
  d date;
  extra_used boolean;
  wk date;
  weekly_used boolean;
begin
  perform public._apply_pending(u);
  d := public.today_madrid();
  extra_used := exists (select 1 from public.extra_grants g where g.user_id = u and g.day = d);
  wk := date_trunc('week', d::timestamp)::date;
  weekly_used := exists (select 1 from public.weekly_extras w where w.user_id = u and w.week_start = wk);
  return jsonb_build_object(
    'day', d,
    'server_time', now(),
    'resets_at', ((d + 1)::timestamp at time zone 'Europe/Madrid'),
    'extra_used_today', extra_used,
    'weekly_extra_used', weekly_used,
    'focus', (
      select jsonb_build_object('ends_at', f.ends_at, 'limit_ids', to_jsonb(f.limit_ids))
        from public.focus_sessions f
       where f.user_id = u and f.ends_at > now()),
    'limits', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id,
               'name', l.name,
               'daily_seconds', l.daily_seconds,
               'used_seconds', coalesce(lu.seconds, 0),
               'extra_seconds', coalesce(g.seconds, 0) + coalesce(w.seconds, 0),
               'remaining_seconds', greatest(l.daily_seconds + coalesce(g.seconds, 0) + coalesce(w.seconds, 0) - coalesce(lu.seconds, 0), 0),
               'allow_weekly_extra', l.allow_weekly_extra,
               'weekly_extra_from', l.weekly_extra_from,
               'weekly_extra_available', l.allow_weekly_extra and (l.weekly_extra_from is null or l.weekly_extra_from <= d) and not weekly_used,
               'allow_extra', l.allow_extra,
               'in_grace', l.created_at > now() - interval '10 minutes',
               'extra_from', l.extra_from,
               'extra_available', l.allow_extra and (l.extra_from is null or l.extra_from <= d) and not extra_used,
               'pending_daily_seconds', l.pending_daily_seconds,
               'pending_delete', l.pending_delete,
               'pending_effective', l.pending_effective,
               'suggested_daily_seconds', public._suggested_seconds(l.id, l.daily_seconds, l.created_at,
                    l.pending_daily_seconds is not null or l.pending_delete, l.suggestion_snoozed_until, d),
               'targets', coalesce((
                 select jsonb_agg(jsonb_build_object('kind', t.kind, 'value', t.value, 'remove_on', t.remove_on,
                                                     'label', (select m.label from public.app_meta m
                                                                where m.user_id = u and m.kind = t.kind and m.value = t.value))
                                  order by t.kind, t.value)
                   from public.limit_targets t
                  where t.limit_id = l.id), '[]'::jsonb)
             ) order by l.created_at, l.id)
        from public.limits l
        left join public.limit_usage lu on lu.limit_id = l.id and lu.day = d
        left join public.extra_grants g on g.user_id = u and g.day = d and g.limit_id = l.id
        left join public.weekly_extras w on w.user_id = u and w.week_start = wk and w.day = d and w.limit_id = l.id
       where l.user_id = u), '[]'::jsonb)
  );
end
$$;

-- ---------------------------------------------------------------- configuración (nuevo parámetro opcional)

drop function public.upsert_limit(uuid, text, integer, boolean, jsonb);

create function public.upsert_limit(
  p_id uuid, p_name text, p_daily_seconds integer, p_allow_extra boolean, p_targets jsonb,
  p_allow_weekly_extra boolean default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  u uuid := public._require_user();
  d date;
  cur public.limits%rowtype;
  v_id uuid;
  grace boolean;
  wanted jsonb;
begin
  perform public._apply_pending(u);
  d := public.today_madrid();
  if p_daily_seconds is null or p_daily_seconds not between 0 and 86400 then
    raise exception 'invalid_daily_seconds';
  end if;
  if jsonb_typeof(coalesce(p_targets, '[]'::jsonb)) <> 'array' then
    raise exception 'invalid_targets';
  end if;

  select coalesce(jsonb_agg(distinct jsonb_build_object('kind', k.kind, 'value', k.value)), '[]'::jsonb)
    into wanted
    from jsonb_to_recordset(coalesce(p_targets, '[]'::jsonb)) as k(kind text, value text)
   where k.kind in ('domain', 'win_process', 'android_package', 'special')
     and length(k.value) between 1 and 200;

  if p_id is null then
    insert into public.limits (user_id, name, daily_seconds, allow_extra, allow_weekly_extra)
    values (u, btrim(p_name), p_daily_seconds, coalesce(p_allow_extra, false), coalesce(p_allow_weekly_extra, false))
    returning id into v_id;
    grace := true;
  else
    select * into cur from public.limits where id = p_id and user_id = u for update;
    if not found then
      raise exception 'limit_not_found';
    end if;
    v_id := p_id;
    grace := cur.created_at > now() - interval '10 minutes';

    -- Activar el +5 afloja el límite: entra en vigor mañana. Desactivarlo es inmediato.
    update public.limits
       set name = btrim(p_name),
           allow_extra = coalesce(p_allow_extra, false),
           extra_from = case
             when not coalesce(p_allow_extra, false) then null
             when cur.allow_extra then extra_from
             when grace then null
             else d + 1 end,
           -- +10 semanal: null = no tocarlo (clientes antiguos). Activarlo afloja: entra en vigor mañana.
           allow_weekly_extra = coalesce(p_allow_weekly_extra, cur.allow_weekly_extra),
           weekly_extra_from = case
             when not coalesce(p_allow_weekly_extra, cur.allow_weekly_extra) then null
             when cur.allow_weekly_extra then weekly_extra_from
             when grace then null
             else d + 1 end,
           updated_at = now()
     where id = v_id;

    if p_daily_seconds <= cur.daily_seconds or grace then
      update public.limits
         set daily_seconds = p_daily_seconds,
             pending_daily_seconds = null,
             pending_effective = case when pending_delete then pending_effective end
       where id = v_id;
    else
      update public.limits
         set pending_daily_seconds = p_daily_seconds, pending_effective = d + 1
       where id = v_id;
    end if;
  end if;

  if exists (select 1 from public.limit_targets t join jsonb_to_recordset(wanted) as w(kind text, value text) on w.kind = t.kind and w.value = t.value
              where t.user_id = u and t.limit_id <> v_id) then
    raise exception 'target_in_use';
  end if;

  -- Identificadores que sobran: se quitan mañana (o ya, si el límite es recién creado).
  if grace then
    delete from public.limit_targets t
     where t.limit_id = v_id
       and not exists (select 1 from jsonb_to_recordset(wanted) as w(kind text, value text) where w.kind = t.kind and w.value = t.value);
  else
    update public.limit_targets t
       set remove_on = d + 1
     where t.limit_id = v_id and t.remove_on is null
       and not exists (select 1 from jsonb_to_recordset(wanted) as w(kind text, value text) where w.kind = t.kind and w.value = t.value);
  end if;

  -- Identificadores deseados: se añaden (o se rescatan si estaban pendientes de quitarse).
  insert into public.limit_targets (user_id, limit_id, kind, value)
  select u, v_id, w.kind, w.value from jsonb_to_recordset(wanted) as w(kind text, value text)
  on conflict (user_id, kind, value) do update set remove_on = null;

  -- Un límite nuevo arranca contando lo ya usado hoy.
  if p_id is null then
    insert into public.limit_usage (limit_id, day, user_id, seconds)
    select v_id, d, u, least(coalesce(sum(us.seconds), 0), 86400)::integer
      from public.usage us
     where us.user_id = u and us.day = d
       and exists (select 1 from jsonb_to_recordset(wanted) as w(kind text, value text) where public._target_matches(w.kind, w.value, us.kind, us.value))
    on conflict (limit_id, day) do nothing;
  end if;

  return public.get_state();
end
$$;

-- ---------------------------------------------------------------- +10 semanal

-- Concede 10 minutos extra a un límite. Una vez por semana en total. Valen hasta las 00:00 de hoy.
create function public.grant_weekly_extra(p_limit_id uuid, p_device text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  u uuid := public._require_user();
  d date;
  lim public.limits%rowtype;
begin
  perform public._apply_pending(u);
  d := public.today_madrid();
  select * into lim from public.limits where id = p_limit_id and user_id = u;
  if not found then
    raise exception 'limit_not_found';
  end if;
  if not lim.allow_weekly_extra or (lim.weekly_extra_from is not null and lim.weekly_extra_from > d) then
    raise exception 'extra_not_allowed';
  end if;
  if exists (select 1 from public.focus_sessions f
              where f.user_id = u and f.ends_at > now() and p_limit_id = any (f.limit_ids)) then
    raise exception 'extra_not_allowed';
  end if;
  begin
    insert into public.weekly_extras (user_id, week_start, day, limit_id, device)
    values (u, date_trunc('week', d::timestamp)::date, d, p_limit_id, coalesce(nullif(btrim(p_device), ''), '?'));
  exception when unique_violation then
    raise exception 'weekly_extra_already_used';
  end;
  return public.get_state();
end
$$;

-- ---------------------------------------------------------------- permisos y Realtime

revoke all on function
  public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean),
  public.grant_weekly_extra(uuid, text)
from public, anon, authenticated;

grant execute on function
  public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean),
  public.grant_weekly_extra(uuid, text)
to authenticated;

alter publication supabase_realtime add table public.weekly_extras;
