-- ============================================================================
-- Migration: 20261230000002_academic_master_data_and_subject_teacher_scope.sql
-- Description:
--   1. Verify at most one active school year exists, then enforce via partial
--      unique index + atomic admin RPC set_active_school_year(uuid).
--   2. Add narrow subject-teacher roster RPC get_assigned_class_roster(uuid)
--      returning ONLY (id, lrn, first_name, last_name, section_id) for active
--      school-year teaching assignments, without widening students_select.
-- ============================================================================

-- ── 1. Guard & Enforce Single Active School Year ─────────────────────────────

DO $$
DECLARE
  v_active_count integer;
BEGIN
  SELECT COUNT(*) INTO v_active_count
  FROM public.school_years
  WHERE is_active = true;

  IF v_active_count > 1 THEN
    RAISE EXCEPTION
      'Cannot create uq_school_years_single_active: % school_years rows are currently marked is_active = true. Deactivate extra active school years before re-running.',
      v_active_count;
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_school_years_single_active
  ON public.school_years (is_active)
  WHERE is_active = true;

CREATE OR REPLACE FUNCTION public.set_active_school_year(p_sy_id uuid)
RETURNS public.school_years
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated public.school_years;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: administrator access required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.school_years WHERE id = p_sy_id) THEN
    RAISE EXCEPTION 'School year not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.school_years
  SET is_active = false
  WHERE is_active = true
    AND id <> p_sy_id;

  UPDATE public.school_years
  SET is_active = true
  WHERE id = p_sy_id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.set_active_school_year(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_active_school_year(uuid) TO authenticated;


-- ── 2. Subject-Teacher Scoped Roster RPC (No Face Descriptors / Sensitive Cols)
-- Keeps students_select strictly adviser-only; limits subject teachers to
-- active-school-year teaching_assignments and minimal roster columns.

CREATE OR REPLACE FUNCTION public.get_assigned_class_roster(p_section_id uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  lrn text,
  first_name text,
  last_name text,
  section_id uuid
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT
    s.id,
    s.lrn,
    s.first_name,
    s.last_name,
    s.section_id
  FROM public.students s
  WHERE public.is_active_staff()
    AND (p_section_id IS NULL OR s.section_id = p_section_id)
    AND (
      public.is_admin()
      OR public.is_adviser_of_section(s.section_id)
      OR EXISTS (
        SELECT 1
        FROM public.teaching_assignments ta
        JOIN public.sections sec ON sec.id = ta.section_id
        JOIN public.school_years sy ON sy.id = sec.school_year_id
        WHERE ta.teacher_id = auth.uid()
          AND ta.section_id = s.section_id
          AND sy.is_active = true
      )
    )
  ORDER BY s.last_name, s.first_name;
$$;

REVOKE ALL ON FUNCTION public.get_assigned_class_roster(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_assigned_class_roster(uuid) TO authenticated;
