-- Non-blocking concurrent index cleanup (run AFTER 20261220_index_query_alignment.sql).
-- IMPORTANT: Execute OUTSIDE a transaction block in Supabase SQL Editor.
-- Preflight: verify idx_scan = 0 in pg_stat_user_indexes before dropping.
-- marks_subject_code_fkey was dropped in 20261214_custom_subjects_and_support.sql,
-- and all marks queries filter by profile_id or (profile_id, subject_code) PK.

DROP INDEX CONCURRENTLY IF EXISTS public.marks_subject_code_idx;
