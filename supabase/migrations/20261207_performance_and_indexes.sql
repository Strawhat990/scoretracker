-- Performance indexes, automatic rate_limits cleanup, and full zero-anon lockdown
-- Additive and non-disruptive: safe to run on live production database.

-- 1. Lookup & sort indexes for /api/recover and /api/admin/overview
create index if not exists profiles_recovery_key_hash_idx
  on public.profiles(recovery_key_hash)
  where recovery_key_hash is not null;

create index if not exists profiles_reg_no_lower_idx
  on public.profiles(lower(btrim(reg_no)))
  where recovery_pin_hash is not null and reg_no is not null;

create index if not exists profiles_updated_at_idx
  on public.profiles(updated_at desc);

create index if not exists devices_last_seen_at_idx
  on public.devices(last_seen_at desc);

create index if not exists rate_limits_window_start_idx
  on public.rate_limits(window_start);

-- 2. Keep rate_limits bounded by probabilistically pruning stale rows (>2h old)
create or replace function public.consume_rate_limit(
  p_key text,
  p_max int,
  p_window_seconds int
)
returns table(allowed boolean, remaining int, retry_after_seconds int)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_row public.rate_limits%rowtype;
  v_elapsed int;
begin
  if random() < 0.05 then
    delete from public.rate_limits
    where window_start < v_now - interval '2 hours';
  end if;

  insert into public.rate_limits (key, count, window_start)
  values (p_key, 1, v_now)
  on conflict (key) do update
    set
      count = case
        when extract(epoch from (v_now - rate_limits.window_start)) >= p_window_seconds then 1
        else rate_limits.count + 1
      end,
      window_start = case
        when extract(epoch from (v_now - rate_limits.window_start)) >= p_window_seconds then v_now
        else rate_limits.window_start
      end
  returning * into v_row;

  v_elapsed := greatest(0, floor(extract(epoch from (v_now - v_row.window_start)))::int);

  if v_row.count > p_max then
    return query select false, 0, greatest(1, p_window_seconds - v_elapsed);
  else
    return query select true, greatest(0, p_max - v_row.count), 0;
  end if;
end;
$$;

revoke all on function public.consume_rate_limit(text, int, int) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, int, int) to service_role;

-- 3. Remove remaining public anon access on subjects (all reads go via BFF)
drop policy if exists "anon read - subjects" on public.subjects;
revoke all on public.subjects from anon, authenticated;
