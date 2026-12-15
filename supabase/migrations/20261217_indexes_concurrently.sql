-- Non-blocking concurrent index upgrade (run AFTER 20261216_atomic_rpcs_and_hardening.sql).
-- IMPORTANT: Execute each statement OUTSIDE a transaction block in Supabase SQL Editor.

-- 1. Enforce unique active sync_codes(code_hash) atomically & index expires_at for pruning
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS sync_codes_active_code_hash_uidx
  ON public.sync_codes(code_hash)
  WHERE used_at IS NULL AND code_hash IS NOT NULL;

DROP INDEX CONCURRENTLY IF EXISTS public.sync_codes_active_code_hash_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.sync_codes_code_hash_idx;

CREATE INDEX CONCURRENTLY IF NOT EXISTS sync_codes_expires_at_idx
  ON public.sync_codes(expires_at);

-- 2. Drop dead rate_limits window_start index once SARGable expires_at index handles pruning
DROP INDEX CONCURRENTLY IF EXISTS public.rate_limits_window_start_idx;

-- 3. Cover checkRegNoCollision across profiles without PINs & unfilterable support_queries sort
CREATE INDEX CONCURRENTLY IF NOT EXISTS profiles_reg_no_canon_idx
  ON public.profiles(lower(btrim(reg_no)))
  WHERE reg_no IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS support_queries_created_at_idx
  ON public.support_queries(created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS devices_profile_active_idx
  ON public.devices(profile_id)
  WHERE revoked_at IS NULL;
