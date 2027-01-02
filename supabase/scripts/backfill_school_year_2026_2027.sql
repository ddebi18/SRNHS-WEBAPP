-- ============================================================================
-- Script: supabase/scripts/backfill_school_year_2026_2027.sql
-- Purpose:
--   1. READ-ONLY DIAGNOSTICS (run Step 1 first):
--      - Show NULL school_year_id row counts & date ranges across sections,
--        enrollments, grades, and class_qr_sessions so you can confirm they
--        belong to S.Y. 2026-2027.
--      - Report any duplicate grades (within NULL rows OR conflicting with
--        existing S.Y. 2026-2027 rows), including differences in grade or
--        is_published. Never deletes grades automatically.
--   2. SAFE BACKFILL (run Step 2 only after confirming Step 1):
--      - Aborts if any grade duplicate/conflict exists.
--      - Backfills school_year_id to S.Y. 2026-2027 where NULL.
-- ============================================================================

-- ── STEP 1: READ-ONLY DIAGNOSTICS (RUN THIS FIRST) ───────────────────────────

-- 1a. Active school year check
SELECT id, name, is_active, start_date, end_date
FROM public.school_years
ORDER BY is_active DESC, name DESC;

-- 1b. Row counts & date spans of NULL school_year_id records
SELECT 'sections' AS table_name,
       COUNT(*) FILTER (WHERE school_year_id IS NULL) AS null_sy_count,
       COUNT(*) AS total_count,
       MIN(created_at) AS earliest_created,
       MAX(created_at) AS latest_created
FROM public.sections
UNION ALL
SELECT 'enrollments',
       COUNT(*) FILTER (WHERE school_year_id IS NULL),
       COUNT(*),
       MIN(created_at),
       MAX(created_at)
FROM public.enrollments
UNION ALL
SELECT 'grades',
       COUNT(*) FILTER (WHERE school_year_id IS NULL),
       COUNT(*),
       MIN(created_at),
       MAX(created_at)
FROM public.grades
UNION ALL
SELECT 'class_qr_sessions',
       COUNT(*) FILTER (WHERE school_year_id IS NULL),
       COUNT(*),
       MIN(created_at),
       MAX(created_at)
FROM public.class_qr_sessions;

-- 1c. Duplicate grades among NULL school_year_id rows
SELECT
  g.student_id,
  g.subject_id,
  g.quarter,
  COUNT(*) AS duplicate_count,
  ARRAY_AGG(g.id ORDER BY g.updated_at DESC, g.created_at DESC) AS grade_ids,
  ARRAY_AGG(g.grade ORDER BY g.updated_at DESC, g.created_at DESC) AS grade_values,
  ARRAY_AGG(g.is_published ORDER BY g.updated_at DESC, g.created_at DESC) AS published_flags,
  (COUNT(DISTINCT g.grade) > 1) AS has_grade_diff,
  (COUNT(DISTINCT g.is_published) > 1) AS has_published_diff
FROM public.grades g
WHERE g.school_year_id IS NULL
GROUP BY g.student_id, g.subject_id, g.quarter
HAVING COUNT(*) > 1;

-- 1d. Conflicts between NULL school_year_id rows and existing S.Y. 2026-2027 rows
SELECT
  g_null.id AS null_row_id,
  g_sy.id AS existing_sy_row_id,
  g_null.student_id,
  g_null.subject_id,
  g_null.quarter,
  g_null.grade AS null_row_grade,
  g_sy.grade AS existing_sy_grade,
  (g_null.grade IS DISTINCT FROM g_sy.grade) AS has_grade_diff,
  g_null.is_published AS null_row_published,
  g_sy.is_published AS existing_sy_published,
  (g_null.is_published IS DISTINCT FROM g_sy.is_published) AS has_published_diff,
  g_null.updated_at AS null_updated_at,
  g_sy.updated_at AS existing_sy_updated_at
FROM public.grades g_null
JOIN public.school_years sy ON sy.name = 'S.Y. 2026-2027'
JOIN public.grades g_sy
  ON g_sy.student_id = g_null.student_id
 AND g_sy.subject_id = g_null.subject_id
 AND g_sy.quarter = g_null.quarter
 AND g_sy.school_year_id = sy.id
WHERE g_null.school_year_id IS NULL;


-- ── STEP 2: SAFE BACKFILL (RUN ONLY AFTER CONFIRMING STEP 1 OUTPUT) ──────────
-- (Uncomment BEGIN..COMMIT when ready to apply.)

/*
BEGIN;

DO $$
DECLARE
  v_sy_id uuid;
  v_null_dupes integer;
  v_sy_conflicts integer;
BEGIN
  SELECT id INTO v_sy_id
  FROM public.school_years
  WHERE name = 'S.Y. 2026-2027' AND is_active = true
  LIMIT 1;

  IF v_sy_id IS NULL THEN
    RAISE EXCEPTION 'Active school year S.Y. 2026-2027 not found.';
  END IF;

  SELECT COUNT(*) INTO v_null_dupes
  FROM (
    SELECT 1
    FROM public.grades
    WHERE school_year_id IS NULL
    GROUP BY student_id, subject_id, quarter
    HAVING COUNT(*) > 1
  ) d;

  SELECT COUNT(*) INTO v_sy_conflicts
  FROM public.grades g_null
  JOIN public.grades g_sy
    ON g_sy.student_id = g_null.student_id
   AND g_sy.subject_id = g_null.subject_id
   AND g_sy.quarter = g_null.quarter
   AND g_sy.school_year_id = v_sy_id
  WHERE g_null.school_year_id IS NULL;

  IF v_null_dupes > 0 OR v_sy_conflicts > 0 THEN
    RAISE EXCEPTION
      'Backfill aborted: % duplicate NULL grade group(s) and % conflict(s) with S.Y. 2026-2027 found. Resolve them manually first (nothing was deleted).',
      v_null_dupes, v_sy_conflicts;
  END IF;

  -- Temporarily disable Rule B lock trigger only for NULL school_year_id backfill
  ALTER TABLE public.sections DISABLE TRIGGER trg_sections_lock_check;

  UPDATE public.sections
  SET school_year_id = v_sy_id
  WHERE school_year_id IS NULL;

  ALTER TABLE public.sections ENABLE TRIGGER trg_sections_lock_check;

  UPDATE public.enrollments
  SET school_year_id = v_sy_id
  WHERE school_year_id IS NULL;

  UPDATE public.class_qr_sessions
  SET school_year_id = v_sy_id
  WHERE school_year_id IS NULL;

  UPDATE public.grades
  SET school_year_id = v_sy_id
  WHERE school_year_id IS NULL;
END;
$$;

COMMIT;
*/
