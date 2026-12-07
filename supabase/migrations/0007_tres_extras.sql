-- 0.7.0: el +10 semanal pasa a 3 usos de 10 minutos por semana (en total, entre todos los límites).

alter table public.weekly_extras add column n smallint not null default 1 check (n between 1 and 3);
alter table public.weekly_extras drop constraint weekly_extras_pkey;
alter table public.weekly_extras add primary key (user_id, week_start, n);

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

create or replace function public.grant_weekly_extra(p_limit_id uuid, p_device text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  u uuid := public._require_user();
  d date;
  wk date;
  used integer;
  lim public.limits%rowtype;
begin
  perform public._apply_pending(u);
  d := public.today_madrid();
  wk := date_trunc('week', d::timestamp)::date;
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
  used := (select count(*) from public.weekly_extras w where w.user_id = u and w.week_start = wk);
  if used >= 3 then
    raise exception 'weekly_extra_already_used';
  end if;
  begin
    insert into public.weekly_extras (user_id, week_start, n, day, limit_id, device)
    values (u, wk, used + 1, d, p_limit_id, coalesce(nullif(btrim(p_device), ''), '?'));
  exception when unique_violation then
    -- dos dispositivos a la vez: el segundo reintenta desde la app
    raise exception 'weekly_extra_already_used';
  end;
  return public.get_state();
end
$$;
