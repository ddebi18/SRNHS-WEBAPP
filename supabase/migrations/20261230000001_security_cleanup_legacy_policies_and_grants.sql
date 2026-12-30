-- ============================================================================
-- Security Follow-Up: Drop Legacy Permissive Policies & Revoke Anon Grants
-- ============================================================================

-- ── 1. public.students: Revoke anon write/reference grants & drop legacy policies
REVOKE ALL ON public.students FROM anon;

DROP POLICY IF EXISTS "anon_read_students" ON public.students;
DROP POLICY IF EXISTS "anon_write_students" ON public.students;
DROP POLICY IF EXISTS "anon_update_students" ON public.students;
DROP POLICY IF EXISTS "anon_delete_students" ON public.students;
DROP POLICY IF EXISTS "Admins full access to students" ON public.students;
DROP POLICY IF EXISTS "Teachers view students in assigned sections" ON public.students;


-- ── 2. public.recognition_events: Drop legacy public/anon/metadata policies ──
DROP POLICY IF EXISTS "Allow anon and authenticated read recognition events" ON public.recognition_events;
DROP POLICY IF EXISTS "Allow anon and authenticated insert recognition events" ON public.recognition_events;
DROP POLICY IF EXISTS "Edge & System Insert on recognition_events" ON public.recognition_events;
DROP POLICY IF EXISTS "Admin Full Access on recognition_events" ON public.recognition_events;
DROP POLICY IF EXISTS "Teacher Matched-Only Access on recognition_events" ON public.recognition_events;
DROP POLICY IF EXISTS "Admins full access to recognition events" ON public.recognition_events;
DROP POLICY IF EXISTS "Service role full access recognition events" ON public.recognition_events;


-- ── 3. public.classroom_attendance: Drop duplicate legacy policies ───────────
DROP POLICY IF EXISTS "Admins full access to classroom attendance" ON public.classroom_attendance;
DROP POLICY IF EXISTS "Teachers insert/update attendance in assigned sections" ON public.classroom_attendance;
DROP POLICY IF EXISTS "Teachers select attendance in assigned sections" ON public.classroom_attendance;
DROP POLICY IF EXISTS "ca_service_role_all" ON public.classroom_attendance;
DROP POLICY IF EXISTS "ca_teacher_delete_own_section" ON public.classroom_attendance;
DROP POLICY IF EXISTS "ca_teacher_insert_own_section" ON public.classroom_attendance;
DROP POLICY IF EXISTS "ca_teacher_select_own_section" ON public.classroom_attendance;
DROP POLICY IF EXISTS "ca_teacher_update_own_section" ON public.classroom_attendance;


-- ── 4. public.student_access_grants, student_violations, sms_notifications ──
DROP POLICY IF EXISTS "Staff can insert access grants" ON public.student_access_grants;
DROP POLICY IF EXISTS "Staff can read access grants" ON public.student_access_grants;
DROP POLICY IF EXISTS "Staff can update access grants" ON public.student_access_grants;

DROP POLICY IF EXISTS "Admins full access to violations" ON public.student_violations;
DROP POLICY IF EXISTS "Teachers insert violations for students in assigned sections" ON public.student_violations;
DROP POLICY IF EXISTS "Teachers view violations for students in assigned sections" ON public.student_violations;

DROP POLICY IF EXISTS "Admins full access to SMS notifications" ON public.sms_notifications;


-- ── 5. storage.objects: Drop redundant legacy unidentified-captures policies ─
DROP POLICY IF EXISTS "Admin Read Unidentified Captures" ON storage.objects;
DROP POLICY IF EXISTS "Delete policy 1upshba_0" ON storage.objects;
DROP POLICY IF EXISTS "Edge Upload Unidentified Captures" ON storage.objects;
