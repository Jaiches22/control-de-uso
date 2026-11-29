-- 0.6.1: aviso de 10 minutos por límite, uso por horas y nombre único del portátil.

-- ---------------------------------------------------------------- aviso de 10 minutos

alter table public.limits add column warn_10 boolean not null default false;

-- ---------------------------------------------------------------- uso por horas

create table public.usage_hourly (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  hour smallint not null check (hour between 0 and 23),
  kind text not null check (kind in ('domain', 'win_process', 'android_package', 'special')),
  value text not null check (length(value) between 1 and 200),
  device text not null,
  seconds integer not null default 0,
  primary key (user_id, day, hour, kind, value, device)
);
alter table public.usage_hourly enable row level security;
create policy own_select on public.usage_hourly for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.usage_hourly from anon, authenticated;
grant select on public.usage_hourly to authenticated;

create or replace function public.add_usage(p_device text, p_entries jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  u uuid := public._require_user();
  d date;
  e record;
  e_day date;
  secs integer;
  keys jsonb;
  h smallint;
begin
  if p_device is null or length(btrim(p_device)) not between 1 and 40 then
    raise exception 'invalid_device';
  end if;
  perform public._apply_pending(u);
  d := public.today_madrid();
  h := extract(hour from (now() at time zone 'Europe/Madrid'))::smallint;

  for e in
    select x.kind, x.value, x.seconds, x.day, x.also
      from jsonb_to_recordset(coalesce(p_entries, '[]'::jsonb))
           as x(kind text, value text, seconds integer, day date, also jsonb)
  loop
    if e.seconds is null or e.seconds <= 0 then
      continue;
    end if;
    secs := least(e.seconds, 86400);
    e_day := coalesce(e.day, d);
    if e_day > d or e_day < d - 7 then
      e_day := d;
    end if;
    keys := jsonb_build_array(jsonb_build_object('kind', e.kind, 'value', e.value));
    if jsonb_typeof(e.also) = 'array' then
      keys := keys || e.also;
    end if;

    insert into public.usage (user_id, day, kind, value, device, seconds)
    select distinct u, e_day, k.kind, k.value, btrim(p_device), secs
      from jsonb_to_recordset(keys) as k(kind text, value text)
     where k.kind in ('domain', 'win_process', 'android_package', 'special')
       and length(k.value) between 1 and 200
    on conflict (user_id, day, kind, value, device)
    do update set seconds = least(public.usage.seconds + excluded.seconds, 86400);

    -- Reparto por horas (hora de Madrid en que llega el dato; solo el uso de hoy).
    if e_day = d then
      insert into public.usage_hourly (user_id, day, hour, kind, value, device, seconds)
      select distinct u, e_day, h, k.kind, k.value, btrim(p_device), least(secs, 3600)
        from jsonb_to_recordset(keys) as k(kind text, value text)
       where k.kind in ('domain', 'win_process', 'android_package', 'special')
         and length(k.value) between 1 and 200
      on conflict (user_id, day, hour, kind, value, device)
      do update set seconds = least(public.usage_hourly.seconds + excluded.seconds, 3600);
    end if;

    insert into public.limit_usage (limit_id, day, user_id, seconds)
    select distinct t.limit_id, e_day, u, secs
      from public.limit_targets t
      join jsonb_to_recordset(keys) as k(kind text, value text)
        on public._target_matches(t.kind, t.value, k.kind, k.value)
     where t.user_id = u
    on conflict (limit_id, day)
    do update set seconds = least(public.limit_usage.seconds + excluded.seconds, 86400),
                  updated_at = now();
  end loop;

  return public.get_state();
end
$$;

create or replace function public.get_stats_range(
  p_from date, p_to date, p_bucket text default null, p_device text default null,
  p_kind text default null, p_value text default null
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  u uuid := public._require_user();
  d date := public.today_madrid();
  d_to date := least(coalesce(p_to, d), d);
  d_from date := least(coalesce(p_from, d_to - 13), d_to);
  n_days integer;
  bucket text := p_bucket;
  step interval;
begin
  if d_from < d_to - 3700 then
    d_from := d_to - 3700;
  end if;
  n_days := d_to - d_from + 1;
  if bucket is null then
    bucket := case when n_days <= 31 then 'day' when n_days <= 182 then 'week' when n_days <= 1100 then 'month' else 'year' end;
  end if;
  if bucket not in ('day', 'week', 'month', 'year') then
    raise exception 'invalid_bucket';
  end if;
  step := ('1 ' || bucket)::interval;

  return jsonb_build_object(
    'bucket', bucket,
    'from', d_from,
    'to', d_to,
    'days', n_days,
    'today', d,
    -- todos los dispositivos que han registrado algo alguna vez, para que su color no cambie al filtrar
    'devices', coalesce((select jsonb_agg(x.device order by x.device)
                           from (select distinct us.device from public.usage us where us.user_id = u) x), '[]'::jsonb),
    'total', coalesce((
      select sum(us.seconds) from public.usage us
       where us.user_id = u and us.day between d_from and d_to
         and (p_device is null or us.device = p_device)
         and case when p_kind is null then us.kind <> 'special' else us.kind = p_kind and us.value = p_value end), 0),
    'previous_total', coalesce((
      select sum(us.seconds) from public.usage us
       where us.user_id = u and us.day between d_from - n_days and d_from - 1
         and (p_device is null or us.device = p_device)
         and case when p_kind is null then us.kind <> 'special' else us.kind = p_kind and us.value = p_value end), 0),
    'series', (
      select coalesce(jsonb_agg(jsonb_build_object('start', g::date, 'devices', coalesce(s.devices, '{}'::jsonb)) order by g), '[]'::jsonb)
        from generate_series(date_trunc(bucket, d_from::timestamp), date_trunc(bucket, d_to::timestamp), step) as g
        left join (
          select b, jsonb_object_agg(device, seconds) as devices
            from (
              select date_trunc(bucket, us.day::timestamp) as b, us.device, sum(us.seconds)::bigint as seconds
                from public.usage us
               where us.user_id = u and us.day between d_from and d_to
                 and (p_device is null or us.device = p_device)
                 and case when p_kind is null then us.kind <> 'special' else us.kind = p_kind and us.value = p_value end
               group by 1, 2
            ) per_device
           group by b
        ) s on s.b = g),
    -- 24 franjas: uso por hora del día, sumando el periodo (solo hay datos desde la 0.6.1)
    'hours', (
      select coalesce(jsonb_agg(jsonb_build_object('start', g, 'devices', coalesce(s.devices, '{}'::jsonb)) order by g), '[]'::jsonb)
        from generate_series(0, 23) as g
        left join (
          select hour, jsonb_object_agg(device, seconds) as devices
            from (
              select uh.hour, uh.device, sum(uh.seconds)::bigint as seconds
                from public.usage_hourly uh
               where uh.user_id = u and uh.day between d_from and d_to
                 and (p_device is null or uh.device = p_device)
                 and case when p_kind is null then uh.kind <> 'special' else uh.kind = p_kind and uh.value = p_value end
               group by 1, 2
            ) per_device
           group by hour
        ) s on s.hour = g),
    'hours_since', (select min(uh.day) from public.usage_hourly uh where uh.user_id = u),
    'top', (
      select coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'value', t.value, 'seconds', t.seconds, 'devices', t.devices)
                                order by t.seconds desc), '[]'::jsonb)
        from (
          select kind, value, sum(seconds)::bigint as seconds, jsonb_object_agg(device, seconds) as devices
            from (
              select us.kind, us.value, us.device, sum(us.seconds)::bigint as seconds
                from public.usage us
               where us.user_id = u and us.day between d_from and d_to
                 and (p_device is null or us.device = p_device)
               group by 1, 2, 3
            ) per_device
           group by kind, value
           order by 3 desc
           limit 40
        ) t)
  );
end
$$;

-- ---------------------------------------------------------------- estado (añade warn_10)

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
               'warn_10', l.warn_10,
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

drop function public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean);

create function public.upsert_limit(
  p_id uuid, p_name text, p_daily_seconds integer, p_allow_extra boolean, p_targets jsonb,
  p_allow_weekly_extra boolean default null, p_warn_10 boolean default null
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
    insert into public.limits (user_id, name, daily_seconds, allow_extra, allow_weekly_extra, warn_10)
    values (u, btrim(p_name), p_daily_seconds, coalesce(p_allow_extra, false), coalesce(p_allow_weekly_extra, false), coalesce(p_warn_10, false))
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

revoke all on function
  public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean, boolean),
  public.add_usage(text, jsonb),
  public.get_stats_range(date, date, text, text, text, text)
from public, anon, authenticated;

grant execute on function
  public.upsert_limit(uuid, text, integer, boolean, jsonb, boolean, boolean),
  public.add_usage(text, jsonb),
  public.get_stats_range(date, date, text, text, text, text)
to authenticated;
