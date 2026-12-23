-- ============================================================
-- Rollback-safe Postgres verification for Google Auth & Merge
-- Run in Supabase SQL Editor AFTER applying 20261221_google_auth_identities.sql.
-- Ends with ROLLBACK — leaves zero test rows or side effects in the database.
-- ============================================================

BEGIN;

DO $$
DECLARE
  v_src uuid := '00000000-0000-4000-8000-0000000000a1';
  v_tgt uuid := '00000000-0000-4000-8000-0000000000b2';
  v_other uuid := '00000000-0000-4000-8000-0000000000c3';
  v_dev_src uuid := '00000000-0000-4000-8000-0000000000d1';
  v_dev_empty uuid := '00000000-0000-4000-8000-0000000000d2';
  v_src_empty uuid := '00000000-0000-4000-8000-0000000000a2';
  v_tgt_empty uuid := '00000000-0000-4000-8000-0000000000b3';
  v_sub text := 'verify-sub-' || gen_random_uuid()::text;
  v_sub_other text := 'verify-sub-other-' || gen_random_uuid()::text;
  v_nonce text := 'verify-nonce-' || replace(gen_random_uuid()::text, '-', '');
  v_ok boolean;
  v_reason text;
  v_count int;
  v_num numeric;
  v_archived boolean;
  v_reg text;
  v_ts1 timestamptz;
  v_ts2 timestamptz;
  v_mark public.marks%ROWTYPE;
BEGIN
  -- 1. Seed source & target profiles for full merge verification
  INSERT INTO public.profiles (id, name, reg_no, has_custom_subjects)
  VALUES
    (v_src, 'Source Student', 'REGCOLLIDE1', true),
    (v_tgt, '', NULL, true),
    (v_other, 'Other Owner', 'REGCOLLIDE1', false);

  INSERT INTO public.devices (device_id, profile_id, secret_hash)
  VALUES (v_dev_src, v_src, repeat('a', 64));

  INSERT INTO public.auth_identities (profile_id, provider, provider_sub, email, name)
  VALUES (v_tgt, 'google', v_sub, 'verify@example.com', 'Target User');

  -- Case-differing subject FIN101 (target) vs fin101 (source)
  -- Archived target subject MBA131 receiving non-null marks from source
  INSERT INTO public.profile_subjects (profile_id, code, short_name, full_name, trimester, sort_order, split_up, is_archived)
  VALUES
    (v_tgt, 'FIN101', 'FIN', 'Finance', 1, 1, '[{"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#C81E32"},{"key":"cia2","label":"CIA 2","shortLabel":"CIA2","group":"internal","maxRaw":25,"weight":25,"color":"#D4A373"},{"key":"class_participation","label":"CP","shortLabel":"CP","group":"internal","maxRaw":15,"weight":15,"color":"#D49A3A","subItems":{"count":2,"maxEach":10,"mode":"avg","labelPrefix":"Q","keyPrefix":"quiz"}}]'::jsonb, false),
    (v_tgt, 'MBA131', 'A/C', 'Accounting', 1, 2, '[{"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#C81E32"}]'::jsonb, true),
    (v_src, 'fin101', 'fin', 'Finance Lower', 1, 1, '[{"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#C81E32"}]'::jsonb, false);

  INSERT INTO public.marks (profile_id, subject_code, cia1, cia2, custom_marks, updated_at)
  VALUES
    (v_tgt, 'FIN101', 10, NULL, '{"quiz1": 8}'::jsonb, now() - interval '10 minutes'),
    (v_src, 'fin101', 14, 21, '{"quiz2": 6}'::jsonb, now() - interval '5 minutes'),
    (v_src, 'MBA131', 12, NULL, '{}'::jsonb, now() - interval '5 minutes'),
    (v_src, 'mba134', NULL, NULL, '{}'::jsonb, now() - interval '5 minutes');

  UPDATE public.marks SET mcq1 = 10, mcq2 = 15 WHERE profile_id = v_src AND subject_code = 'mba134';

  -- Extra marks: non-null beats null; source-newer wins; target-newer wins (MUST NOT be clobbered by v_now)
  INSERT INTO public.extra_marks (profile_id, type, marks, updated_at)
  VALUES
    (v_tgt, 'mentoring', NULL, now() - interval '1 minute'),
    (v_src, 'mentoring', 42, now() - interval '10 minutes'),
    (v_tgt, 'aim', 60, now() - interval '10 minutes'),
    (v_src, 'aim', 75, now() - interval '1 minute'),
    (v_tgt, 'outreach', 88, now() - interval '1 minute'),
    (v_src, 'outreach', 12, now() - interval '10 days');

  -- Custom subItems component with maxRaw (15) !== weight (20): rollup MUST scale to maxRaw (15)
  INSERT INTO public.profile_subjects (profile_id, code, short_name, full_name, trimester, sort_order, split_up, is_archived)
  VALUES
    (v_tgt, 'MKT201', 'MKT', 'Marketing', 2, 1, '[{"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":20,"color":"#C81E32","subItems":{"count":2,"maxEach":10,"mode":"avg","labelPrefix":"Q","keyPrefix":"quiz"}}]'::jsonb, false);
  INSERT INTO public.marks (profile_id, subject_code, custom_marks, updated_at)
  VALUES
    (v_tgt, 'MKT201', '{"quiz1": 8}'::jsonb, now() - interval '10 minutes'),
    (v_src, 'MKT201', '{"quiz2": 6}'::jsonb, now() - interval '5 minutes');

  -- 2. Assert google_link_changed aborts merge without mutation
  SELECT m.merged, m.reason INTO v_ok, v_reason
  FROM public.merge_profiles(v_src, v_tgt, v_dev_src, repeat('b', 64), 'wrong-sub') m;
  IF v_ok OR v_reason <> 'google_link_changed' THEN
    RAISE EXCEPTION 'FAIL: expected google_link_changed, got (%, %)', v_ok, v_reason;
  END IF;
  RAISE NOTICE 'PASS: google_link_changed aborts merge cleanly';

  -- 3. Assert source_already_linked aborts merge cleanly
  INSERT INTO public.auth_identities (profile_id, provider, provider_sub, email)
  VALUES (v_src, 'google', v_sub_other, 'src@example.com');

  SELECT m.merged, m.reason INTO v_ok, v_reason
  FROM public.merge_profiles(v_src, v_tgt, v_dev_src, repeat('b', 64), v_sub) m;
  IF v_ok OR v_reason <> 'source_already_linked' THEN
    RAISE EXCEPTION 'FAIL: expected source_already_linked, got (%, %)', v_ok, v_reason;
  END IF;
  DELETE FROM public.auth_identities WHERE profile_id = v_src;
  RAISE NOTICE 'PASS: source_already_linked aborts merge cleanly';

  -- 4. Execute valid merge
  SELECT m.merged, m.reason INTO v_ok, v_reason
  FROM public.merge_profiles(v_src, v_tgt, v_dev_src, repeat('c', 64), v_sub) m;
  IF NOT v_ok OR v_reason <> 'merged' THEN
    RAISE EXCEPTION 'FAIL: expected merged, got (%, %)', v_ok, v_reason;
  END IF;

  -- Assert zero orphaned case-differing fin101 rows; FIN101 merged cleanly + custom rollup recomputed
  SELECT count(*) INTO v_count FROM public.marks WHERE profile_id = v_tgt AND lower(subject_code) = 'fin101';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: expected 1 merged FIN101 row, got %', v_count;
  END IF;
  SELECT * INTO v_mark FROM public.marks WHERE profile_id = v_tgt AND subject_code = 'FIN101';
  IF v_mark.cia1 <> 14 OR v_mark.cia2 <> 21 OR v_mark.class_participation <> 10.5 THEN
    -- quiz1=8 + quiz2=6 out of 2*10=20, weight 15 => (14/20)*15 = 10.5
    RAISE EXCEPTION 'FAIL: FIN101 merge mismatch: cia1=%, cia2=%, cp=%', v_mark.cia1, v_mark.cia2, v_mark.class_participation;
  END IF;
  RAISE NOTICE 'PASS: case-insensitive FIN101 merge + subItems rollup verified';

  -- Assert archived target subject MBA131 became unarchived
  SELECT is_archived INTO v_archived FROM public.profile_subjects WHERE profile_id = v_tgt AND code = 'MBA131';
  IF v_archived IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'FAIL: expected MBA131 unarchived, got %', v_archived;
  END IF;
  RAISE NOTICE 'PASS: archived target subject unarchived on receiving marks';

  -- Assert default MCQ rollup computed on lowercase mba134 inserted row: (10+15)/5 = 5.0
  SELECT class_participation INTO v_num FROM public.marks WHERE profile_id = v_tgt AND lower(subject_code) = 'mba134';
  IF v_num IS DISTINCT FROM 5.0 THEN
    RAISE EXCEPTION 'FAIL: expected mba134 MCQ CP=5.0, got %', v_num;
  END IF;
  RAISE NOTICE 'PASS: default MCQ rollup verified on lowercase insert';

  -- Assert extra_marks merge rules (including target-newer preserved!)
  SELECT marks INTO v_num FROM public.extra_marks WHERE profile_id = v_tgt AND type = 'mentoring';
  IF v_num IS DISTINCT FROM 42 THEN
    RAISE EXCEPTION 'FAIL: expected mentoring=42, got %', v_num;
  END IF;
  SELECT marks INTO v_num FROM public.extra_marks WHERE profile_id = v_tgt AND type = 'aim';
  IF v_num IS DISTINCT FROM 75 THEN
    RAISE EXCEPTION 'FAIL: expected aim=75, got %', v_num;
  END IF;
  SELECT marks INTO v_num FROM public.extra_marks WHERE profile_id = v_tgt AND type = 'outreach';
  IF v_num IS DISTINCT FROM 88 THEN
    RAISE EXCEPTION 'FAIL: expected target-newer outreach=88 preserved, got %', v_num;
  END IF;
  RAISE NOTICE 'PASS: extra_marks merge rules verified (including target-newer)';

  -- Assert custom subItems rollup scales to comp.maxRaw (15), not comp.weight (20): (8+6)/20 * 15 = 10.5
  SELECT cia1 INTO v_num FROM public.marks WHERE profile_id = v_tgt AND subject_code = 'MKT201';
  IF v_num IS DISTINCT FROM 10.5 THEN
    RAISE EXCEPTION 'FAIL: expected MKT201 cia1 rollup=10.5 (maxRaw=15), got %', v_num;
  END IF;
  RAISE NOTICE 'PASS: merge_profiles subItems rollup scales to maxRaw verified';

  -- Assert reg_no collision did NOT overwrite target
  SELECT reg_no INTO v_reg FROM public.profiles WHERE id = v_tgt;
  IF v_reg IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL: expected colliding reg_no skipped, got %', v_reg;
  END IF;
  RAISE NOTICE 'PASS: reg_no collision safely skipped';

  -- 5. Assert relink_empty_profile_device source_has_data guard + happy path
  INSERT INTO public.profiles (id) VALUES (v_src_empty), (v_tgt_empty);
  INSERT INTO public.devices (device_id, profile_id, secret_hash) VALUES (v_dev_empty, v_src_empty, repeat('d', 64));
  INSERT INTO public.auth_identities (profile_id, provider, provider_sub, email) VALUES (v_tgt_empty, 'google', v_sub_other, 'e@example.com');
  INSERT INTO public.marks (profile_id, subject_code, cia1) VALUES (v_src_empty, 'MBA131', 5);

  SELECT r.relinked, r.reason INTO v_ok, v_reason
  FROM public.relink_empty_profile_device(v_dev_empty, v_src_empty, v_tgt_empty, repeat('e', 64), true, v_sub_other) r;
  IF v_ok OR v_reason <> 'source_has_data' THEN
    RAISE EXCEPTION 'FAIL: expected source_has_data, got (%, %)', v_ok, v_reason;
  END IF;

  DELETE FROM public.marks WHERE profile_id = v_src_empty;
  SELECT r.relinked, r.reason INTO v_ok, v_reason
  FROM public.relink_empty_profile_device(v_dev_empty, v_src_empty, v_tgt_empty, repeat('e', 64), true, v_sub_other) r;
  IF NOT v_ok OR v_reason <> 'relinked' THEN
    RAISE EXCEPTION 'FAIL: expected relinked, got (%, %)', v_ok, v_reason;
  END IF;
  SELECT count(*) INTO v_count FROM public.profiles WHERE id = v_src_empty;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: expected empty unreferenced source profile deleted after Case 3 relink, found %', v_count;
  END IF;
  RAISE NOTICE 'PASS: relink_empty_profile_device source_has_data guard + empty orphan cleanup verified';

  -- Also verify use_cloud (p_copy_meta := false) preserves source profile intact
  INSERT INTO public.profiles (id) VALUES (v_src_empty);
  INSERT INTO public.devices (device_id, profile_id, secret_hash) VALUES ('00000000-0000-4000-8000-0000000000d9', v_src_empty, repeat('f', 64));
  INSERT INTO public.marks (profile_id, subject_code, cia1) VALUES (v_src_empty, 'MBA131', 7);
  SELECT r.relinked, r.reason INTO v_ok, v_reason
  FROM public.relink_empty_profile_device('00000000-0000-4000-8000-0000000000d9', v_src_empty, v_tgt_empty, repeat('1', 64), false, v_sub_other) r;
  IF NOT v_ok OR v_reason <> 'relinked' THEN
    RAISE EXCEPTION 'FAIL: expected use_cloud relinked, got (%, %)', v_ok, v_reason;
  END IF;
  SELECT count(*) INTO v_count FROM public.profiles WHERE id = v_src_empty;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: use_cloud deleted source profile!';
  END IF;
  RAISE NOTICE 'PASS: relink_empty_profile_device use_cloud preserves source profile';

  -- 6. Assert consume_oauth_nonce single-use replay protection
  IF NOT public.consume_oauth_nonce(v_nonce, now() + interval '10 minutes') THEN
    RAISE EXCEPTION 'FAIL: first nonce consume returned false';
  END IF;
  IF public.consume_oauth_nonce(v_nonce, now() + interval '10 minutes') THEN
    RAISE EXCEPTION 'FAIL: replayed nonce consume returned true';
  END IF;
  RAISE NOTICE 'PASS: consume_oauth_nonce single-use enforced';

  -- 7. Assert save_device_mark rejects stale expected_updated_at and advances monotonically
  SELECT updated_at INTO v_ts1 FROM public.save_device_mark(
    v_tgt, 'MBA131', '{"cia1":13}'::jsonb, '{}'::jsonb, ARRAY['cia1'], false, '[]'::jsonb, now(), NULL
  );
  SELECT updated_at INTO v_ts2 FROM public.save_device_mark(
    v_tgt, 'MBA131', '{"cia1":1}'::jsonb, '{}'::jsonb, ARRAY['cia1'], false, '[]'::jsonb, now(), v_ts1 - interval '5 seconds'
  );
  SELECT cia1 INTO v_num FROM public.marks WHERE profile_id = v_tgt AND subject_code = 'MBA131';
  IF v_num <> 13 OR v_ts2 <> v_ts1 THEN
    RAISE EXCEPTION 'FAIL: stale save_device_mark overwrote row: cia1=%, ts1=%, ts2=%', v_num, v_ts1, v_ts2;
  END IF;
  SELECT updated_at INTO v_ts2 FROM public.save_device_mark(
    v_tgt, 'MBA131', '{"cia1":15}'::jsonb, '{}'::jsonb, ARRAY['cia1'], false, '[]'::jsonb, now() - interval '1 hour', v_ts1
  );
  IF v_ts2 <= v_ts1 THEN
    RAISE EXCEPTION 'FAIL: updated_at did not advance monotonically: ts1=%, ts2=%', v_ts1, v_ts2;
  END IF;
  RAISE NOTICE 'PASS: save_device_mark stale guard + monotonic updated_at verified';

  -- 8. Assert profile_has_data finds populated row past row 500
  INSERT INTO public.marks (profile_id, subject_code)
  SELECT v_other, 'TMP' || lpad(g::text, 4, '0') FROM generate_series(1, 520) g;
  IF public.profile_has_data(v_other) THEN
    RAISE EXCEPTION 'FAIL: empty 520 rows should report false';
  END IF;
  UPDATE public.marks SET cia1 = 1 WHERE profile_id = v_other AND subject_code = 'TMP0515';
  IF NOT public.profile_has_data(v_other) THEN
    RAISE EXCEPTION 'FAIL: populated row 515 should report true';
  END IF;
  RAISE NOTICE 'PASS: profile_has_data exact beyond row 500 verified';

  -- 9. Assert save_device_extra_mark stale guard + monotonic updated_at
  DECLARE
    v_ext_conflict boolean;
    v_ext_marks numeric;
    v_ext_ts1 timestamptz;
    v_ext_ts2 timestamptz;
    v_chk_conflict boolean;
    v_chk_row jsonb;
    v_rename_blocked boolean := false;
  BEGIN
    SELECT s.conflict, s.marks, s.updated_at INTO v_ext_conflict, v_ext_marks, v_ext_ts1
    FROM public.save_device_extra_mark(v_tgt, 'mentoring', 55, now(), NULL) s;
    IF v_ext_conflict OR v_ext_marks <> 55 THEN
      RAISE EXCEPTION 'FAIL: initial save_device_extra_mark failed: conflict=%, marks=%', v_ext_conflict, v_ext_marks;
    END IF;
    SELECT s.conflict, s.marks, s.updated_at INTO v_ext_conflict, v_ext_marks, v_ext_ts2
    FROM public.save_device_extra_mark(v_tgt, 'mentoring', 10, now(), v_ext_ts1 - interval '5 seconds') s;
    IF NOT v_ext_conflict OR v_ext_marks <> 55 OR v_ext_ts2 <> v_ext_ts1 THEN
      RAISE EXCEPTION 'FAIL: stale save_device_extra_mark did not conflict: conflict=%, marks=%', v_ext_conflict, v_ext_marks;
    END IF;
    SELECT s.conflict, s.marks, s.updated_at INTO v_ext_conflict, v_ext_marks, v_ext_ts2
    FROM public.save_device_extra_mark(v_tgt, 'mentoring', 66, now() - interval '1 hour', v_ext_ts1) s;
    IF v_ext_conflict OR v_ext_marks <> 66 OR v_ext_ts2 <= v_ext_ts1 THEN
      RAISE EXCEPTION 'FAIL: save_device_extra_mark monotonic advance failed';
    END IF;
    RAISE NOTICE 'PASS: save_device_extra_mark stale guard + monotonic updated_at verified';

    -- 10. Assert save_device_mark_checked returns explicit conflict even with skewed p_now
    SELECT c.conflict, c.row_data INTO v_chk_conflict, v_chk_row
    FROM public.save_device_mark_checked(
      v_tgt, 'MBA131', '{"cia1":2}'::jsonb, '{}'::jsonb, ARRAY['cia1'], false, '[]'::jsonb, now() - interval '2 hours', v_ts1
    ) c;
    IF NOT v_chk_conflict OR (v_chk_row->>'cia1')::numeric <> 15 THEN
      RAISE EXCEPTION 'FAIL: save_device_mark_checked skewed-clock conflict failed: conflict=%, cia1=%', v_chk_conflict, v_chk_row->>'cia1';
    END IF;
    RAISE NOTICE 'PASS: save_device_mark_checked explicit conflict verified';

    -- 11. Assert rename_profile_subject blocks overwriting non-empty orphaned marks row
    INSERT INTO public.profile_subjects (profile_id, code, short_name, full_name, trimester, sort_order, split_up, is_archived)
    VALUES (v_tgt, 'OLD901', 'OLD', 'Old Subject', 2, 2, '[{"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#C81E32"}]'::jsonb, false);
    INSERT INTO public.marks (profile_id, subject_code, cia1)
    VALUES (v_tgt, 'NEW901', 9);
    BEGIN
      PERFORM * FROM public.rename_profile_subject(
        v_tgt, 'OLD901', 'NEW901', 'NEW', 'New Subject', 2, NULL,
        '[{"key":"cia1","label":"CIA 1","shortLabel":"CIA1","group":"internal","maxRaw":15,"weight":15,"color":"#C81E32"}]'::jsonb,
        2, false
      );
    EXCEPTION WHEN unique_violation THEN
      v_rename_blocked := true;
    END;
    IF NOT v_rename_blocked THEN
      RAISE EXCEPTION 'FAIL: rename_profile_subject allowed overwriting non-empty orphan marks';
    END IF;
    SELECT cia1 INTO v_num FROM public.marks WHERE profile_id = v_tgt AND subject_code = 'NEW901';
    IF v_num IS DISTINCT FROM 9 THEN
      RAISE EXCEPTION 'FAIL: orphan marks NEW901 was altered: %', v_num;
    END IF;
    RAISE NOTICE 'PASS: rename_profile_subject orphan marks protection verified';
  END;

  -- 12. Assert anon/authenticated locked out of new tables and RPCs
  IF has_table_privilege('anon', 'public.auth_identities', 'SELECT')
     OR has_table_privilege('authenticated', 'public.auth_identities', 'SELECT')
     OR has_table_privilege('anon', 'public.oauth_used_nonces', 'SELECT')
     OR has_table_privilege('authenticated', 'public.oauth_used_nonces', 'SELECT')
     OR has_function_privilege('anon', 'public.merge_profiles(uuid,uuid,uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.relink_empty_profile_device(uuid,uuid,uuid,text,boolean,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.profile_has_data(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.save_device_extra_mark(uuid,text,numeric,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.save_device_extra_mark(uuid,text,numeric,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.save_device_mark_checked(uuid,text,jsonb,jsonb,text[],boolean,jsonb,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.save_device_mark_checked(uuid,text,jsonb,jsonb,text[],boolean,jsonb,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.rename_profile_subject(uuid,text,text,text,text,integer,text,jsonb,integer,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL: anon/authenticated privilege leak detected';
  END IF;
  IF to_regprocedure('public._fold_identifier(text)') IS NOT NULL THEN
    IF public._fold_identifier(U&' \0130' || U&'\200B' || '2410506 ') <> 'i2410506' THEN
      RAISE EXCEPTION 'FAIL: _fold_identifier did not match canonicalFoldLower';
    END IF;
    IF has_function_privilege('anon', 'public._fold_identifier(text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public._fold_identifier(text)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.create_profile_subject(uuid,text,text,text,integer,integer,text,jsonb,integer,timestamptz)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.create_profile_subject(uuid,text,text,text,integer,integer,text,jsonb,integer,timestamptz)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.prune_empty_orphan_profiles(integer,integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.prune_empty_orphan_profiles(integer,integer)', 'EXECUTE') THEN
      RAISE EXCEPTION 'FAIL: v2 hardening RPC privilege leak detected';
    END IF;
    RAISE NOTICE 'PASS: security_hardening_v2 RPC folding & zero-anon grants verified';
  END IF;
  RAISE NOTICE 'PASS: zero-anon RLS and RPC privilege lockdown verified';
END $$;

ROLLBACK;
