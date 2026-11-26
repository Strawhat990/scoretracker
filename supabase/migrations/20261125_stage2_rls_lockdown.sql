-- Stage 2: RLS & RPC Lockdown
-- ONLY run this AFTER BFF routes are deployed to Vercel with SUPABASE_SERVICE_ROLE_KEY
-- and SESSION_SIGNING_SECRET configured in production!

-- 1. Drop permissive anon policies on all user tables
drop policy if exists "anon full access - profiles" on public.profiles;
drop policy if exists "anon full access - devices" on public.devices;
drop policy if exists "anon full access - sync_codes" on public.sync_codes;
drop policy if exists "anon full access - marks" on public.marks;
drop policy if exists "anon full access - extra_marks" on public.extra_marks;

-- Keep subjects publicly readable (static curriculum metadata)
drop policy if exists "anon read - subjects" on public.subjects;
create policy "anon read - subjects" on public.subjects
  for select using (true);

-- 2. Revoke direct table privileges from anon and authenticated on private user tables
revoke all on public.profiles from anon, authenticated;
revoke all on public.devices from anon, authenticated;
revoke all on public.sync_codes from anon, authenticated;
revoke all on public.marks from anon, authenticated;
revoke all on public.extra_marks from anon, authenticated;
revoke all on public.security_events from anon, authenticated;
revoke all on public.rate_limits from anon, authenticated;

-- 3. Lock down legacy SECURITY DEFINER RPCs so outsiders cannot call them directly
revoke all on function public.create_sync_code(uuid) from public, anon, authenticated;
grant execute on function public.create_sync_code(uuid) to service_role;

revoke all on function public.redeem_sync_code(text, uuid) from public, anon, authenticated;
grant execute on function public.redeem_sync_code(text, uuid) to service_role;
