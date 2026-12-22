-- ============================================================
-- Run standalone OUTSIDE a transaction block (CREATE INDEX CONCURRENTLY)
-- Pre-flight confirmed: dup_marks_case = 0, dup_profile_subjects_case = 0
-- ============================================================

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS marks_profile_code_lower_uidx
  ON public.marks (profile_id, lower(subject_code));

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS profile_subjects_profile_code_lower_uidx
  ON public.profile_subjects (profile_id, lower(code));
