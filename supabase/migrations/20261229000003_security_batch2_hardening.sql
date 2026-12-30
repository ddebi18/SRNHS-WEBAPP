-- ============================================================================
-- Security Batch 2: Hardening (Items 6-11)
--  6. students: advisers can update only face registration fields; admin keeps full edit
--  7. students: column-level SELECT grants + RPCs for face matching & admin-only fields
--  8. staff_profiles: restrict read access to self or active staff (block guardians)
--  9. storage: private buckets + role-checked storage.objects policies
-- 10. pre-migration tables: ensure definitions, enable RLS, least-privilege policies
-- 11. SECURITY DEFINER functions: enforce SET search_path = public
-- ============================================================================

-- ── 6. students: Adviser Update Restriction (Face Fields Only) ───────────────

CREATE OR REPLACE FUNCTION public.trg_students_adviser_face_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.lrn IS DISTINCT FROM OLD.lrn
    OR NEW.first_name IS DISTINCT FROM OLD.first_name
    OR NEW.middle_name IS DISTINCT FROM OLD.middle_name
    OR NEW.last_name IS DISTINCT FROM OLD.last_name
    OR NEW.suffix IS DISTINCT FROM OLD.suffix
    OR NEW.gender IS DISTINCT FROM OLD.gender
    OR NEW.sex IS DISTINCT FROM OLD.sex
    OR NEW.birthdate IS DISTINCT FROM OLD.birthdate
    OR NEW.religion IS DISTINCT FROM OLD.religion
    OR NEW.mother_tongue IS DISTINCT FROM OLD.mother_tongue
    OR NEW.ethnic_group IS DISTINCT FROM OLD.ethnic_group
    OR NEW.is_pwd IS DISTINCT FROM OLD.is_pwd
    OR NEW.is_4ps IS DISTINCT FROM OLD.is_4ps
    OR NEW.house_street IS DISTINCT FROM OLD.house_street
    OR NEW.barangay IS DISTINCT FROM OLD.barangay
    OR NEW.city_municipality IS DISTINCT FROM OLD.city_municipality
    OR NEW.province IS DISTINCT FROM OLD.province
    OR NEW.zip_code IS DISTINCT FROM OLD.zip_code
    OR NEW.prev_school_name IS DISTINCT FROM OLD.prev_school_name
    OR NEW.prev_grade_level IS DISTINCT FROM OLD.prev_grade_level
    OR NEW.prev_general_average IS DISTINCT FROM OLD.prev_general_average
    OR NEW.school_year_admitted IS DISTINCT FROM OLD.school_year_admitted
    OR NEW.grade_level IS DISTINCT FROM OLD.grade_level
    OR NEW.section_id IS DISTINCT FROM OLD.section_id
    OR NEW.parent_consent IS DISTINCT FROM OLD.parent_consent
    OR NEW.consent_date IS DISTINCT FROM OLD.consent_date
  THEN
    RAISE EXCEPTION 'Forbidden: only administrators can modify student profile or enrollment fields'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_students_adviser_face_only ON public.students;
CREATE TRIGGER trg_students_adviser_face_only
  BEFORE UPDATE ON public.students
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_students_adviser_face_only();


-- ── 7. students: Column-Level SELECT Grants + Scoped RPCs ────────────────────

REVOKE SELECT ON public.students FROM anon, authenticated;

GRANT SELECT (
  id,
  lrn,
  first_name,
  middle_name,
  last_name,
  suffix,
  gender,
  sex,
  birthdate,
  house_street,
  barangay,
  city_municipality,
  province,
  zip_code,
  prev_school_name,
  prev_grade_level,
  school_year_admitted,
  grade_level,
  section_id,
  parent_consent,
  consent_date,
  photo_urls,
  created_at
) ON public.students TO authenticated;

GRANT SELECT ON public.students TO service_role;

CREATE OR REPLACE FUNCTION public.get_face_matching_gallery(p_section_id uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  lrn text,
  first_name text,
  last_name text,
  grade_level integer,
  section_id uuid,
  photo_urls jsonb,
  face_descriptors jsonb,
  face_descriptor_version integer,
  parent_consent boolean,
  created_at timestamptz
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
    s.grade_level,
    s.section_id,
    to_jsonb(s.photo_urls) AS photo_urls,
    to_jsonb(s.face_descriptors) AS face_descriptors,
    s.face_descriptor_version,
    s.parent_consent,
    s.created_at
  FROM public.students s
  WHERE public.is_active_staff()
    AND (p_section_id IS NULL OR s.section_id = p_section_id)
    AND (public.is_admin() OR public.is_adviser_of_section(s.section_id))
  ORDER BY s.last_name, s.first_name;
$$;

REVOKE ALL ON FUNCTION public.get_face_matching_gallery(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_face_matching_gallery(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_admin_student_sensitive_fields()
RETURNS TABLE (
  id uuid,
  religion text,
  mother_tongue text,
  ethnic_group text,
  is_pwd boolean,
  is_4ps boolean,
  prev_general_average numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: administrator access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.religion,
    s.mother_tongue,
    s.ethnic_group,
    s.is_pwd,
    s.is_4ps,
    s.prev_general_average
  FROM public.students s;
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_student_sensitive_fields() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_admin_student_sensitive_fields() TO authenticated;


-- ── 8. staff_profiles: Block Guardians from Reading All Staff ────────────────

DROP POLICY IF EXISTS "sp_authenticated_read" ON public.staff_profiles;
DROP POLICY IF EXISTS "sp_staff_read" ON public.staff_profiles;
CREATE POLICY "sp_staff_read" ON public.staff_profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.is_active_staff()
  );


-- ── 9. Storage: Private Buckets & Role-Checked Policies ──────────────────────

INSERT INTO storage.buckets (id, name, public)
VALUES
  ('face-registrations', 'face-registrations', false),
  ('student-portraits', 'student-portraits', false),
  ('unidentified-captures', 'unidentified-captures', false),
  ('announcement-attachments', 'announcement-attachments', false),
  ('violation-evidence', 'violation-evidence', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- student-portraits & unidentified-captures: active staff read/insert, admin delete
DROP POLICY IF EXISTS "staff_read_student_portraits" ON storage.objects;
CREATE POLICY "staff_read_student_portraits" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id IN ('student-portraits', 'unidentified-captures') AND public.is_active_staff());

DROP POLICY IF EXISTS "staff_insert_student_portraits" ON storage.objects;
CREATE POLICY "staff_insert_student_portraits" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id IN ('student-portraits', 'unidentified-captures') AND public.is_active_staff());

DROP POLICY IF EXISTS "admin_delete_student_portraits" ON storage.objects;
CREATE POLICY "admin_delete_student_portraits" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id IN ('student-portraits', 'unidentified-captures') AND public.is_admin());

-- violation-evidence: active staff read/insert (no guardian access), admin delete
DROP POLICY IF EXISTS "staff_read_violation_evidence" ON storage.objects;
CREATE POLICY "staff_read_violation_evidence" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'violation-evidence' AND public.is_active_staff());

DROP POLICY IF EXISTS "staff_insert_violation_evidence" ON storage.objects;
CREATE POLICY "staff_insert_violation_evidence" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'violation-evidence' AND public.is_active_staff());

DROP POLICY IF EXISTS "admin_delete_violation_evidence" ON storage.objects;
CREATE POLICY "admin_delete_violation_evidence" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'violation-evidence' AND public.is_admin());

-- announcement-attachments: staff read/insert; guardians read only for visible announcements
DROP POLICY IF EXISTS "staff_read_announcement_attachments" ON storage.objects;
CREATE POLICY "staff_read_announcement_attachments" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'announcement-attachments' AND public.is_active_staff());

DROP POLICY IF EXISTS "guardian_read_announcement_attachments" ON storage.objects;
CREATE POLICY "guardian_read_announcement_attachments" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'announcement-attachments'
    AND EXISTS (
      SELECT 1
      FROM public.announcement_attachments aa
      JOIN public.announcements a ON a.id = aa.announcement_id
      WHERE aa.storage_path = name
        AND (
          a.audience_type = 'school'
          OR (
            a.audience_type = 'grade_level'
            AND a.audience_id IN (
              SELECT s.grade_level::text FROM public.students s
              WHERE s.id IN (SELECT public.get_guardian_student_ids())
            )
          )
          OR (
            a.audience_type = 'section'
            AND a.audience_id IN (
              SELECT s.section_id::text FROM public.students s
              WHERE s.id IN (SELECT public.get_guardian_student_ids())
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS "staff_insert_announcement_attachments" ON storage.objects;
CREATE POLICY "staff_insert_announcement_attachments" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'announcement-attachments' AND public.is_active_staff());

DROP POLICY IF EXISTS "admin_delete_announcement_attachments" ON storage.objects;
CREATE POLICY "admin_delete_announcement_attachments" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'announcement-attachments' AND public.is_admin());


-- ── 10. Pre-Migration Tables: Ensure Definitions, Enable RLS & Policies ──────

CREATE TABLE IF NOT EXISTS public.classroom_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  section_id uuid REFERENCES public.sections(id) ON DELETE SET NULL,
  subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL,
  date date NOT NULL DEFAULT CURRENT_DATE,
  status text NOT NULL CHECK (status IN ('present', 'late', 'absent', 'excused')),
  marked_by uuid REFERENCES public.staff_profiles(id) ON DELETE SET NULL,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.classroom_attendance ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ca_admin_all" ON public.classroom_attendance;
CREATE POLICY "ca_admin_all" ON public.classroom_attendance
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "ca_staff_select" ON public.classroom_attendance;
CREATE POLICY "ca_staff_select" ON public.classroom_attendance
  FOR SELECT TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "ca_staff_insert" ON public.classroom_attendance;
CREATE POLICY "ca_staff_insert" ON public.classroom_attendance
  FOR INSERT TO authenticated
  WITH CHECK (public.is_active_staff());

DROP POLICY IF EXISTS "ca_staff_update" ON public.classroom_attendance;
CREATE POLICY "ca_staff_update" ON public.classroom_attendance
  FOR UPDATE TO authenticated
  USING (public.is_active_staff())
  WITH CHECK (public.is_active_staff());

DROP POLICY IF EXISTS "ca_service_role" ON public.classroom_attendance;
CREATE POLICY "ca_service_role" ON public.classroom_attendance
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);


CREATE TABLE IF NOT EXISTS public.recognition_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid REFERENCES public.students(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  camera_id text,
  gate_id text,
  confidence_score numeric,
  top_similarity_score numeric,
  status text,
  candidate_student_ids uuid[],
  captured_image_path text,
  source text,
  captured_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.recognition_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rec_events_admin_all" ON public.recognition_events;
CREATE POLICY "rec_events_admin_all" ON public.recognition_events
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "rec_events_staff_select" ON public.recognition_events;
CREATE POLICY "rec_events_staff_select" ON public.recognition_events
  FOR SELECT TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "rec_events_staff_insert" ON public.recognition_events;
CREATE POLICY "rec_events_staff_insert" ON public.recognition_events
  FOR INSERT TO authenticated
  WITH CHECK (public.is_active_staff());

DROP POLICY IF EXISTS "rec_events_service_role" ON public.recognition_events;
CREATE POLICY "rec_events_service_role" ON public.recognition_events
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);


CREATE TABLE IF NOT EXISTS public.student_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  label text,
  purpose text,
  expires_at timestamptz NOT NULL,
  is_shared boolean NOT NULL DEFAULT true,
  max_uses integer,
  use_count integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'pending',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.student_access_grants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sag_admin_all" ON public.student_access_grants;
CREATE POLICY "sag_admin_all" ON public.student_access_grants
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "sag_staff_select" ON public.student_access_grants;
CREATE POLICY "sag_staff_select" ON public.student_access_grants
  FOR SELECT TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "sag_staff_update" ON public.student_access_grants;
CREATE POLICY "sag_staff_update" ON public.student_access_grants
  FOR UPDATE TO authenticated
  USING (public.is_active_staff())
  WITH CHECK (public.is_active_staff());

DROP POLICY IF EXISTS "sag_service_role" ON public.student_access_grants;
CREATE POLICY "sag_service_role" ON public.student_access_grants
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);


CREATE TABLE IF NOT EXISTS public.student_violations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  reported_by uuid REFERENCES public.staff_profiles(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text,
  severity text NOT NULL CHECK (severity IN ('minor', 'moderate', 'severe')),
  incident_date timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.student_violations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sv_admin_all" ON public.student_violations;
CREATE POLICY "sv_admin_all" ON public.student_violations
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "sv_staff_select" ON public.student_violations;
CREATE POLICY "sv_staff_select" ON public.student_violations
  FOR SELECT TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "sv_staff_insert" ON public.student_violations;
CREATE POLICY "sv_staff_insert" ON public.student_violations
  FOR INSERT TO authenticated
  WITH CHECK (public.is_active_staff() AND (reported_by IS NULL OR reported_by = auth.uid()));

DROP POLICY IF EXISTS "sv_service_role" ON public.student_violations;
CREATE POLICY "sv_service_role" ON public.student_violations
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);


CREATE TABLE IF NOT EXISTS public.sms_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid REFERENCES public.students(id) ON DELETE SET NULL,
  guardian_phone text,
  masked_phone text,
  message text,
  event_type text,
  status text,
  provider text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sms_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sms_admin_select" ON public.sms_notifications;
CREATE POLICY "sms_admin_select" ON public.sms_notifications
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "sms_service_role" ON public.sms_notifications;
CREATE POLICY "sms_service_role" ON public.sms_notifications
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);


-- ── 11. Set search_path on All SECURITY DEFINER Functions ────────────────────

REVOKE ALL ON FUNCTION public.is_teacher_assigned(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_teacher_assigned(uuid, uuid) TO authenticated;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef = true
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public;', r.sig);
  END LOOP;
END;
$$;
