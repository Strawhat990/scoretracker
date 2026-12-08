-- Additive, non-blocking security, performance, and indexing upgrade
-- Safe on live production database: zero dropped columns, zero table renames,
-- and CONCURRENTLY index builds avoid blocking concurrent reads/writes.
-- Note: Execute each CREATE INDEX CONCURRENTLY statement outside a transaction block.

-- 1. Core lookup & sort indexes (including missing 20261207 indexes on live DB)
CREATE INDEX CONCURRENTLY IF NOT EXISTS profiles_recovery_key_hash_idx
  ON public.profiles(recovery_key_hash)
  WHERE recovery_key_hash IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS profiles_reg_no_lower_idx
  ON public.profiles(lower(btrim(reg_no)))
  WHERE recovery_pin_hash IS NOT NULL AND reg_no IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS profiles_updated_at_idx
  ON public.profiles(updated_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS devices_last_seen_at_idx
  ON public.devices(last_seen_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS rate_limits_window_start_idx
  ON public.rate_limits(window_start);

-- 2. Missing foreign-key covering & active-sync-code partial indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS marks_subject_code_idx
  ON public.marks(subject_code);

CREATE INDEX CONCURRENTLY IF NOT EXISTS security_events_device_id_idx
  ON public.security_events(device_id)
  WHERE device_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS sync_codes_active_code_hash_idx
  ON public.sync_codes(code_hash, expires_at)
  WHERE used_at IS NULL AND code_hash IS NOT NULL;

-- 3. Automatic rate_limits stale-row pruning (5% probabilistic cleanup, >2h old)
CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_key text,
  p_max int,
  p_window_seconds int
)
RETURNS TABLE(allowed boolean, remaining int, retry_after_seconds int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.rate_limits%rowtype;
  v_elapsed int;
BEGIN
  IF random() < 0.05 THEN
    DELETE FROM public.rate_limits
    WHERE window_start < v_now - interval '2 hours';
  END IF;

  INSERT INTO public.rate_limits (key, count, window_start)
  VALUES (p_key, 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET
      count = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN 1
        ELSE rate_limits.count + 1
      END,
      window_start = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN v_now
        ELSE rate_limits.window_start
      END
  RETURNING * INTO v_row;

  v_elapsed := greatest(0, floor(extract(epoch FROM (v_now - v_row.window_start)))::int);

  IF v_row.count > p_max THEN
    RETURN QUERY SELECT false, 0, greatest(1, p_window_seconds - v_elapsed);
  ELSE
    RETURN QUERY SELECT true, greatest(0, p_max - v_row.count), 0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, int, int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, int, int) TO service_role;

-- 4. Index-backed exact lookup RPC for PIN recovery (uses profiles_reg_no_lower_idx)
CREATE OR REPLACE FUNCTION public.find_recovery_pin_candidates(p_reg_no text)
RETURNS TABLE(id uuid, name text, reg_no text, recovery_pin_hash text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.id, p.name, p.reg_no, p.recovery_pin_hash
  FROM public.profiles p
  WHERE p.recovery_pin_hash IS NOT NULL
    AND p.reg_no IS NOT NULL
    AND lower(btrim(p.reg_no)) = lower(btrim(p_reg_no))
  LIMIT 20;
$$;

REVOKE ALL ON FUNCTION public.find_recovery_pin_candidates(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_recovery_pin_candidates(text) TO service_role;

-- 5. Zero-anon lockdown on static subjects table (all reads go via server BFF)
DROP POLICY IF EXISTS "anon read - subjects" ON public.subjects;
REVOKE ALL ON public.subjects FROM anon, authenticated;
