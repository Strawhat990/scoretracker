-- ============================================================
-- MBA Grade Tracker — Index & Query Alignment (Transactional)
-- 1) Align find_recovery_pin_candidates() predicate with profiles_reg_no_lower_idx
-- 2) Collapse 4x support_queries scalar subqueries in get_admin_overview_stats() into 1 scan
-- Safe on live production DB: preserves SECURITY DEFINER, search_path, and service_role grants.
-- ============================================================

-- Preflight (run manually BEFORE applying if legacy rows may contain ASCII control chars):
--   SELECT count(*) FROM public.profiles WHERE reg_no ~ '[\x00-\x1F\x7F]';
-- If count > 0, sanitize once first:
--   UPDATE public.profiles
--   SET reg_no = NULLIF(btrim(regexp_replace(reg_no, '[\x00-\x1F\x7F]', '', 'g')), '')
--   WHERE reg_no ~ '[\x00-\x1F\x7F]';

-- 1. Align predicate with profiles_reg_no_lower_idx: lower(btrim(reg_no))
CREATE OR REPLACE FUNCTION public.find_recovery_pin_candidates(p_reg_no text)
RETURNS TABLE(
  id uuid,
  name text,
  reg_no text,
  recovery_pin_hash text,
  recovery_pin_failed_attempts int,
  recovery_pin_locked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    p.id,
    p.name,
    p.reg_no,
    p.recovery_pin_hash,
    p.recovery_pin_failed_attempts,
    p.recovery_pin_locked_at
  FROM public.profiles p
  WHERE p.recovery_pin_hash IS NOT NULL
    AND p.reg_no IS NOT NULL
    AND lower(btrim(p.reg_no)) =
        lower(btrim(regexp_replace(p_reg_no, '[\x00-\x1F\x7F]', '', 'g')))
  LIMIT 20;
$$;

REVOKE ALL ON FUNCTION public.find_recovery_pin_candidates(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_recovery_pin_candidates(text) TO service_role;

-- 2. Collapse 4 scalar subqueries on support_queries into 1 conditional-aggregation scan
CREATE OR REPLACE FUNCTION public.get_admin_overview_stats()
RETURNS TABLE(
  support_open bigint,
  support_in_progress bigint,
  support_resolved bigint,
  support_total bigint,
  security_events_total bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH sq AS (
    SELECT
      count(*) FILTER (WHERE status = 'open') AS open_cnt,
      count(*) FILTER (WHERE status = 'in_progress') AS in_prog_cnt,
      count(*) FILTER (WHERE status = 'resolved') AS resolved_cnt,
      count(*) AS total_cnt
    FROM public.support_queries
  )
  SELECT
    sq.open_cnt,
    sq.in_prog_cnt,
    sq.resolved_cnt,
    sq.total_cnt,
    (SELECT count(*) FROM public.security_events)
  FROM sq;
$$;

REVOKE ALL ON FUNCTION public.get_admin_overview_stats() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_overview_stats() TO service_role;

NOTIFY pgrst, 'reload schema';
