-- Additive, non-blocking audit indexing and operational retention helper.
-- Safe on live production database: zero dropped tables/columns and CONCURRENTLY index build.
-- Execute CREATE INDEX CONCURRENTLY outside a transaction block.

CREATE INDEX CONCURRENTLY IF NOT EXISTS security_events_event_type_created_idx
  ON public.security_events(event_type, created_at DESC);

-- Bounded cleanup helper for operational tables (service_role only).
-- Call manually or via scheduled job: SELECT * FROM public.prune_operational_tables(90);
CREATE OR REPLACE FUNCTION public.prune_operational_tables(p_event_retention_days int DEFAULT 90)
RETURNS TABLE(
  deleted_security_events bigint,
  deleted_sync_codes bigint,
  deleted_revoked_tokens bigint,
  deleted_rate_limits bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_days int := GREATEST(COALESCE(p_event_retention_days, 90), 7);
  v_events bigint := 0;
  v_sync bigint := 0;
  v_tokens bigint := 0;
  v_rl bigint := 0;
BEGIN
  DELETE FROM public.security_events
  WHERE created_at < v_now - make_interval(days => v_days);
  GET DIAGNOSTICS v_events = ROW_COUNT;

  DELETE FROM public.sync_codes
  WHERE expires_at < v_now - interval '24 hours';
  GET DIAGNOSTICS v_sync = ROW_COUNT;

  DELETE FROM public.admin_revoked_tokens
  WHERE expires_at < v_now;
  GET DIAGNOSTICS v_tokens = ROW_COUNT;

  DELETE FROM public.rate_limits
  WHERE COALESCE(expires_at, window_start + interval '2 hours') < v_now - interval '5 minutes';
  GET DIAGNOSTICS v_rl = ROW_COUNT;

  RETURN QUERY SELECT v_events, v_sync, v_tokens, v_rl;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_operational_tables(int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_operational_tables(int) TO service_role;
