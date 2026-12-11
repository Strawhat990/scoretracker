-- Additive migration: preserve multi-hour lockout windows in rate_limits
-- without premature 2-hour pruning.

ALTER TABLE public.rate_limits
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

CREATE INDEX IF NOT EXISTS rate_limits_expires_at_idx
  ON public.rate_limits(expires_at);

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
  v_ttl interval := make_interval(secs => GREATEST(COALESCE(p_window_seconds, 60), 60));
BEGIN
  IF random() < 0.05 THEN
    DELETE FROM public.rate_limits
    WHERE COALESCE(expires_at, window_start + interval '2 hours') < v_now - interval '5 minutes';
  END IF;

  INSERT INTO public.rate_limits (key, count, window_start, expires_at)
  VALUES (p_key, 1, v_now, v_now + v_ttl)
  ON CONFLICT (key) DO UPDATE
    SET
      count = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN 1
        ELSE rate_limits.count + 1
      END,
      window_start = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN v_now
        else rate_limits.window_start
      END,
      expires_at = CASE
        WHEN extract(epoch FROM (v_now - rate_limits.window_start)) >= p_window_seconds THEN v_now + v_ttl
        ELSE GREATEST(COALESCE(rate_limits.expires_at, v_now + v_ttl), v_now + v_ttl)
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
