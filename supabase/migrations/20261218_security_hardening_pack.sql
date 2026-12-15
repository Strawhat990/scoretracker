-- Additive, zero-downtime security hardening pack:
-- 1) Persistent cumulative recovery PIN failure budget on profiles
-- 2) Updated find_recovery_pin_candidates + atomic failure/reset RPCs
-- 3) Device row locking inside redeem_sync_code to eliminate revocation races
-- 4) Atomic delete_profile_subject RPC (subject + marks purge in single tx)
-- 5) Advisory-locked update_profile_safe RPC for atomic reg_no collision checks & PIN reset

-- 1. Cumulative recovery PIN failure counters on profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS recovery_pin_failed_attempts int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS recovery_pin_locked_at timestamptz;

-- 2. Update find_recovery_pin_candidates to surface failure budget fields
DROP FUNCTION IF EXISTS public.find_recovery_pin_candidates(text);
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
    AND lower(btrim(p.reg_no)) = lower(btrim(p_reg_no))
  LIMIT 20;
$$;

REVOKE ALL ON FUNCTION public.find_recovery_pin_candidates(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_recovery_pin_candidates(text) TO service_role;

-- 3. Atomic persistent PIN failure increment & reset RPCs
CREATE OR REPLACE FUNCTION public.record_recovery_pin_failure(
  p_profile_ids uuid[],
  p_max_attempts int DEFAULT 25
)
RETURNS TABLE(profile_id uuid, failed_attempts int, locked boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cap int := GREATEST(COALESCE(p_max_attempts, 25), 1);
BEGIN
  IF p_profile_ids IS NULL OR array_length(p_profile_ids, 1) IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.profiles p
  SET
    recovery_pin_failed_attempts = LEAST(COALESCE(p.recovery_pin_failed_attempts, 0) + 1, v_cap),
    recovery_pin_locked_at = CASE
      WHEN COALESCE(p.recovery_pin_failed_attempts, 0) + 1 >= v_cap
        THEN COALESCE(p.recovery_pin_locked_at, now())
      ELSE p.recovery_pin_locked_at
    END,
    updated_at = now()
  WHERE p.id = ANY(p_profile_ids)
  RETURNING
    p.id,
    p.recovery_pin_failed_attempts,
    (p.recovery_pin_locked_at IS NOT NULL OR p.recovery_pin_failed_attempts >= v_cap);
END;
$$;

REVOKE ALL ON FUNCTION public.record_recovery_pin_failure(uuid[], int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_recovery_pin_failure(uuid[], int) TO service_role;

CREATE OR REPLACE FUNCTION public.reset_recovery_pin_failures(p_profile_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.profiles
  SET
    recovery_pin_failed_attempts = 0,
    recovery_pin_locked_at = NULL
  WHERE id = p_profile_id
    AND (recovery_pin_failed_attempts <> 0 OR recovery_pin_locked_at IS NOT NULL);
$$;

REVOKE ALL ON FUNCTION public.reset_recovery_pin_failures(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_recovery_pin_failures(uuid) TO service_role;

-- 4. Lock device row FOR UPDATE inside redeem_sync_code to close revocation/concurrency races
CREATE OR REPLACE FUNCTION public.redeem_sync_code(
  p_code_hash text,
  p_current_device_id uuid,
  p_target_device_id uuid,
  p_secret_hash text,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE(redeemed boolean, reason text, profile_id uuid, device_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text;
  v_profile_id uuid;
  v_dev public.devices%ROWTYPE;
  v_final_device_id uuid := COALESCE(p_target_device_id, p_current_device_id);
BEGIN
  SELECT * INTO v_dev
  FROM public.devices d
  WHERE d.device_id = p_current_device_id
  FOR UPDATE;

  IF NOT FOUND OR v_dev.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'device_revoked'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  UPDATE public.sync_codes sc
  SET used_at = p_now
  WHERE sc.code_hash = p_code_hash
    AND sc.used_at IS NULL
    AND sc.expires_at > p_now
  RETURNING sc.code, sc.profile_id INTO v_code, v_profile_id;

  IF v_profile_id IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_code'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  IF v_final_device_id <> p_current_device_id THEN
    INSERT INTO public.devices (device_id, profile_id, secret_hash, claimed_at, last_seen_at)
    VALUES (v_final_device_id, v_profile_id, p_secret_hash, p_now, p_now);

    UPDATE public.devices
    SET revoked_at = p_now
    WHERE device_id = p_current_device_id
      AND revoked_at IS NULL;
  ELSE
    UPDATE public.devices
    SET
      profile_id = v_profile_id,
      secret_hash = p_secret_hash,
      claimed_at = p_now,
      last_seen_at = p_now
    WHERE device_id = p_current_device_id
      AND revoked_at IS NULL;
  END IF;

  RETURN QUERY SELECT true, 'ok'::text, v_profile_id, v_final_device_id;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_sync_code(text, uuid, uuid, text, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_sync_code(text, uuid, uuid, text, timestamptz) TO service_role;

-- 5. Atomic profile subject delete/archive RPC
CREATE OR REPLACE FUNCTION public.delete_profile_subject(
  p_profile_id uuid,
  p_code text,
  p_purge_marks boolean DEFAULT false
)
RETURNS TABLE(deleted boolean, archived boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_profile_id::text));

  IF p_purge_marks THEN
    DELETE FROM public.profile_subjects
    WHERE profile_id = p_profile_id
      AND code = p_code;

    IF NOT FOUND THEN
      RETURN QUERY SELECT false, false;
      RETURN;
    END IF;

    DELETE FROM public.marks
    WHERE profile_id = p_profile_id
      AND subject_code = p_code;

    RETURN QUERY SELECT true, false;
    RETURN;
  END IF;

  UPDATE public.profile_subjects
  SET is_archived = true, updated_at = now()
  WHERE profile_id = p_profile_id
    AND code = p_code;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  RETURN QUERY SELECT false, true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_profile_subject(uuid, text, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_profile_subject(uuid, text, boolean) TO service_role;

-- 6. Atomic profile update with advisory-locked reg_no collision prevention and PIN budget reset
CREATE OR REPLACE FUNCTION public.update_profile_safe(
  p_profile_id uuid,
  p_set_name boolean DEFAULT false,
  p_name text DEFAULT NULL,
  p_set_reg_no boolean DEFAULT false,
  p_reg_no text DEFAULT NULL,
  p_set_pin boolean DEFAULT false,
  p_pin_hash text DEFAULT NULL,
  p_clear_key boolean DEFAULT false,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE(updated boolean, collision boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_current_reg text;
  v_folded_new text;
  v_folded_cur text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('profile:' || p_profile_id::text));

  SELECT reg_no INTO v_current_reg
  FROM public.profiles
  WHERE id = p_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  IF p_set_reg_no AND p_reg_no IS NOT NULL AND btrim(p_reg_no) <> '' THEN
    v_folded_new := lower(btrim(p_reg_no));
    v_folded_cur := CASE WHEN v_current_reg IS NOT NULL THEN lower(btrim(v_current_reg)) ELSE NULL END;
    PERFORM pg_advisory_xact_lock(hashtext('reg_no:' || v_folded_new));

    IF v_folded_cur IS DISTINCT FROM v_folded_new AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id <> p_profile_id
        AND p.reg_no IS NOT NULL
        AND lower(btrim(p.reg_no)) = v_folded_new
    ) THEN
      RETURN QUERY SELECT false, true;
      RETURN;
    END IF;
  END IF;

  UPDATE public.profiles
  SET
    name = CASE WHEN p_set_name THEN NULLIF(p_name, '') ELSE name END,
    reg_no = CASE WHEN p_set_reg_no THEN NULLIF(p_reg_no, '') ELSE reg_no END,
    recovery_pin_hash = CASE WHEN p_set_pin THEN p_pin_hash ELSE recovery_pin_hash END,
    recovery_pin_failed_attempts = CASE WHEN p_set_pin THEN 0 ELSE recovery_pin_failed_attempts END,
    recovery_pin_locked_at = CASE WHEN p_set_pin THEN NULL ELSE recovery_pin_locked_at END,
    recovery_key_hash = CASE WHEN p_clear_key THEN NULL ELSE recovery_key_hash END,
    updated_at = p_now
  WHERE id = p_profile_id;

  RETURN QUERY SELECT true, false;
END;
$$;

REVOKE ALL ON FUNCTION public.update_profile_safe(uuid, boolean, text, boolean, text, boolean, text, boolean, timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_profile_safe(uuid, boolean, text, boolean, text, boolean, text, boolean, timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
