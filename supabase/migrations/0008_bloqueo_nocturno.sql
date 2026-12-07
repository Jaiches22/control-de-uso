-- 0.8.0: bloqueo nocturno por límite (de 0:00 a 8:00, de lunes a viernes por la mañana).

alter table public.limits add column night_block boolean not null default false;
alter table public.limits add column night_block_until timestamptz;

create or replace function public.get_state() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  u uuid := public._require_user();
  d date;
  extra_used boolean;
  wk date;
  weekly_used integer;
begin
  perform public._apply_pending(u);
  d := public.today_madrid();
  extra_used := exists (select 1 from public.extra_grants g where g.user_id = u and g.day = d);
  wk := date_trunc('week', d::timestamp)::date;
  weekly_used := (select count(*) from public.weekly_extras w where w.user_id = u and w.week_start = wk);
  return jsonb_build_object(
    'day', d,
    'server_time', now(),
    'resets_at', ((d + 1)::timestamp at time zone 'Europe/Madrid'),
    'extra_used_today', extra_used,
    'weekly_extra_used', weekly_used >= 3,
    'weekly_extras_left', greatest(3 - weekly_used, 0),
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
               'warn_10', l.warn_10,
               -- Bloqueo nocturno (0:00-8:00 de lunes a viernes; lo aplica cada dispositivo con su reloj).
               'night_block', l.night_block or coalesce(l.night_block_until > now(), false),
               'weekly_extra_from', l.weekly_extra_from,
               'weekly_extra_available', l.allow_weekly_extra and (l.weekly_extra_from is null or l.weekly_extra_from <= d) and weekly_used < 3,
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
        left join lateral (select sum(we.seconds)::integer as seconds from public.weekly_extras we
                            where we.user_id = u and we.week_start = wk and we.day = d and we.limit_id = l.id) w on true
       where l.user_id = u), '[]'::jsonb)
  );
end
$$;

drop function public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean, boolean);

create function public.upsert_limit(
  p_id uuid, p_name text, p_daily_seconds integer, p_allow_extra boolean, p_targets jsonb,
  p_allow_weekly_extra boolean default null, p_warn_10 boolean default null,
  p_night_block boolean default null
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
    insert into public.limits (user_id, name, daily_seconds, allow_extra, allow_weekly_extra, warn_10, night_block)
    values (u, btrim(p_name), p_daily_seconds, coalesce(p_allow_extra, false), coalesce(p_allow_weekly_extra, false), coalesce(p_warn_10, false), coalesce(p_night_block, false))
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
           -- Aviso de 10 minutos: no afloja nada, se aplica al momento. null = no tocarlo.
           warn_10 = coalesce(p_warn_10, cur.warn_10),
           -- Bloqueo nocturno: activarlo es inmediato. Quitarlo afloja: sigue en vigor hasta
           -- las 8:00 de mañana (así no sirve para librarse del bloqueo de esta noche).
           night_block = coalesce(p_night_block, cur.night_block),
           night_block_until = case
             when coalesce(p_night_block, cur.night_block) then null
             when cur.night_block and not grace then ((d + 1)::timestamp + interval '8 hours') at time zone 'Europe/Madrid'
             when grace then null
             else cur.night_block_until end,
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

revoke all on function public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean, boolean, boolean) to authenticated;
