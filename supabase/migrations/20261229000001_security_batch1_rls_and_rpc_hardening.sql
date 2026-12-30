-- ============================================================================
-- Security Batch 1: RLS & RPC Hardening (Items 1-4)
--  1. class_qr_sessions: remove public token enumeration; add validate_class_qr_token RPC
--  2. events, event_attendance, announcements: require active staff for writes & staff reads
--  3. user_logs: restrict INSERT to caller's own auth.uid() and verified role
--  4. get_faculty_attendance_summary / get_faculty_grades_status: self-or-admin guard + search_path
-- ============================================================================

-- ── Shared Security Helpers ──────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.is_active_staff()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_profiles
    WHERE id = auth.uid()
      AND is_active = true
      AND role IN ('admin', 'teacher')
  );
$$;

REVOKE ALL ON FUNCTION public.is_active_staff() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_staff() TO authenticated;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT sp.role::text
      FROM public.staff_profiles sp
      WHERE sp.id = auth.uid()
        AND sp.is_active = true
      LIMIT 1
    ),
    (
      SELECT 'guardian'::text
      FROM public.guardians g
      WHERE g.user_id = auth.uid()
      LIMIT 1
    )
  );
$$;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;


-- ── 1. class_qr_sessions: Remove Public Token Read & Add Narrow RPC ──────────

DROP POLICY IF EXISTS "class_qr_anon_select" ON public.class_qr_sessions;

CREATE OR REPLACE FUNCTION public.validate_class_qr_token(p_token text)
RETURNS TABLE (
  valid boolean,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_session RECORD;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RETURN QUERY SELECT false, 'Missing or invalid QR token.'::text;
    RETURN;
  END IF;

  SELECT expires_at, revoked_at
  INTO v_session
  FROM public.class_qr_sessions
  WHERE token = btrim(p_token)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'Attendance session not found or invalid token.'::text;
    RETURN;
  END IF;

  IF v_session.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'This QR attendance session has been ended.'::text;
    RETURN;
  END IF;

  IF v_session.expires_at <= now() THEN
    RETURN QUERY SELECT false, 'This QR code has expired. Please ask the teacher for the latest code.'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_class_qr_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_class_qr_token(text) TO anon, authenticated;


-- ── 2. events, event_attendance, announcements: Staff-Only Writes & Scoped Reads

DROP POLICY IF EXISTS "events_teacher_write" ON public.events;
CREATE POLICY "events_teacher_write" ON public.events
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_staff()
    AND (created_by IS NULL OR created_by = auth.uid())
  );

DROP POLICY IF EXISTS "event_att_teacher_select" ON public.event_attendance;
CREATE POLICY "event_att_teacher_select" ON public.event_attendance
  FOR SELECT TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "event_att_teacher_insert" ON public.event_attendance;
CREATE POLICY "event_att_teacher_insert" ON public.event_attendance
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_staff()
    AND (recorded_by IS NULL OR recorded_by = auth.uid())
  );

DROP POLICY IF EXISTS "ann_teacher_select" ON public.announcements;
CREATE POLICY "ann_teacher_select" ON public.announcements
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.staff_profiles sp
      WHERE sp.id = auth.uid()
        AND sp.is_active = true
        AND sp.role = 'teacher'
    )
  );

DROP POLICY IF EXISTS "ann_teacher_insert" ON public.announcements;
CREATE POLICY "ann_teacher_insert" ON public.announcements
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_active_staff()
    AND created_by = auth.uid()
  );


-- ── 3. user_logs: Caller Identity & Role Enforcement on INSERT ───────────────

DROP POLICY IF EXISTS "user_logs_insert" ON public.user_logs;
CREATE POLICY "user_logs_insert" ON public.user_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND role = public.current_user_role()
  );


-- ── 4. Faculty Report RPCs: Self-or-Admin Guard + search_path ────────────────

CREATE OR REPLACE FUNCTION public.get_faculty_attendance_summary(
  p_teacher_id uuid,
  p_sy_id uuid DEFAULT NULL,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL
)
RETURNS TABLE (
  total_sessions_held bigint,
  total_attendees_marked bigint,
  present_count bigint,
  late_count bigint,
  absent_count bigint,
  excused_count bigint,
  overall_attendance_rate numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_active_staff() OR (NOT public.is_admin() AND p_teacher_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Forbidden: cannot access another faculty member''s attendance summary'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH sessions AS (
    SELECT cqs.id, cqs.section_id, cqs.subject_id
    FROM public.class_qr_sessions cqs
    WHERE cqs.teacher_id = p_teacher_id
      AND (p_sy_id IS NULL OR cqs.school_year_id = p_sy_id)
      AND (p_start_date IS NULL OR cqs.expires_at::date >= p_start_date)
      AND (p_end_date IS NULL OR cqs.expires_at::date <= p_end_date)
  ),
  records AS (
    SELECT ca.status
    FROM public.classroom_attendance ca
    JOIN sessions s ON s.section_id = ca.section_id AND s.subject_id = ca.subject_id
    WHERE (p_start_date IS NULL OR ca.date >= p_start_date)
      AND (p_end_date IS NULL OR ca.date <= p_end_date)
  )
  SELECT
    (SELECT COUNT(*) FROM sessions)::bigint AS total_sessions_held,
    COUNT(*)::bigint AS total_attendees_marked,
    COUNT(*) FILTER (WHERE status = 'present')::bigint AS present_count,
    COUNT(*) FILTER (WHERE status = 'late')::bigint AS late_count,
    COUNT(*) FILTER (WHERE status = 'absent')::bigint AS absent_count,
    COUNT(*) FILTER (WHERE status = 'excused')::bigint AS excused_count,
    CASE
      WHEN COUNT(*) > 0
      THEN ROUND((COUNT(*) FILTER (WHERE status IN ('present', 'late'))::numeric / COUNT(*)::numeric) * 100, 2)
      ELSE 0.00
    END AS overall_attendance_rate
  FROM records;
END;
$$;

REVOKE ALL ON FUNCTION public.get_faculty_attendance_summary(uuid, uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_faculty_attendance_summary(uuid, uuid, date, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_faculty_grades_status(
  p_teacher_id uuid,
  p_sy_id uuid DEFAULT NULL
)
RETURNS TABLE (
  section_id uuid,
  section_name text,
  grade_level integer,
  subject_id uuid,
  subject_code text,
  subject_title text,
  total_enrolled bigint,
  q1_entered bigint,
  q1_published boolean,
  q2_entered bigint,
  q2_published boolean,
  q3_entered bigint,
  q3_published boolean,
  q4_entered bigint,
  q4_published boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_active_staff() OR (NOT public.is_admin() AND p_teacher_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Forbidden: cannot access another faculty member''s grades status'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    sec.id AS section_id,
    sec.name AS section_name,
    sec.grade_level,
    sub.id AS subject_id,
    COALESCE(sub.code, '')::text AS subject_code,
    COALESCE(sub.title, sub.name, '')::text AS subject_title,
    COUNT(DISTINCT s.id)::bigint AS total_enrolled,
    COUNT(DISTINCT g1.student_id)::bigint AS q1_entered,
    COALESCE(BOOL_AND(g1.is_published), false) AS q1_published,
    COUNT(DISTINCT g2.student_id)::bigint AS q2_entered,
    COALESCE(BOOL_AND(g2.is_published), false) AS q2_published,
    COUNT(DISTINCT g3.student_id)::bigint AS q3_entered,
    COALESCE(BOOL_AND(g3.is_published), false) AS q3_published,
    COUNT(DISTINCT g4.student_id)::bigint AS q4_entered,
    COALESCE(BOOL_AND(g4.is_published), false) AS q4_published
  FROM public.teaching_assignments ta
  JOIN public.sections sec ON sec.id = ta.section_id
  JOIN public.subjects sub ON sub.id = ta.subject_id
  LEFT JOIN public.students s ON s.section_id = sec.id
  LEFT JOIN public.grades g1 ON g1.student_id = s.id AND g1.subject_id = sub.id AND g1.quarter = 1 AND (p_sy_id IS NULL OR g1.school_year_id = p_sy_id)
  LEFT JOIN public.grades g2 ON g2.student_id = s.id AND g2.subject_id = sub.id AND g2.quarter = 2 AND (p_sy_id IS NULL OR g2.school_year_id = p_sy_id)
  LEFT JOIN public.grades g3 ON g3.student_id = s.id AND g3.subject_id = sub.id AND g3.quarter = 3 AND (p_sy_id IS NULL OR g3.school_year_id = p_sy_id)
  LEFT JOIN public.grades g4 ON g4.student_id = s.id AND g4.subject_id = sub.id AND g4.quarter = 4 AND (p_sy_id IS NULL OR g4.school_year_id = p_sy_id)
  WHERE ta.teacher_id = p_teacher_id
  GROUP BY sec.id, sec.name, sec.grade_level, sub.id, sub.code, sub.title, sub.name
  ORDER BY sec.grade_level, sec.name, sub.title;
END;
$$;

REVOKE ALL ON FUNCTION public.get_faculty_grades_status(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_faculty_grades_status(uuid, uuid) TO authenticated;
