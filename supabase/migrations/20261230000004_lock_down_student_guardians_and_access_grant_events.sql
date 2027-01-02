-- ============================================================================
-- Migration: 20261230000004_lock_down_student_guardians_and_access_grant_events.sql
-- Description:
--   1. Drop legacy anonymous/open policies on public.student_guardians
--      (anon_read_guardians, anon_update_guardians, anon_write_guardians,
--      anon_delete_guardians) and revoke anon table privileges. Authenticated
--      staff/admin access remains covered by sg_select / sg_write.
--   2. Remove anonymous read and unrestricted insert on
--      public.access_grant_events ("Allow write access events" and
--      "Staff can view access events"), revoke anon table privileges, and
--      replace with authenticated active-staff + service_role policies.
--      Logged-out temporary-access flows use SECURITY DEFINER RPCs
--      (validate_temp_session, claim_temp_session, complete_temp_claim,
--      validate_student_access_token, complete_student_access_grant) and do
--      not query either table directly.
-- ============================================================================

-- ── 1. public.student_guardians ──────────────────────────────────────────────
ALTER TABLE public.student_guardians ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anon_read_guardians" ON public.student_guardians;
DROP POLICY IF EXISTS "anon_update_guardians" ON public.student_guardians;
DROP POLICY IF EXISTS "anon_write_guardians" ON public.student_guardians;
DROP POLICY IF EXISTS "anon_delete_guardians" ON public.student_guardians;

REVOKE ALL ON TABLE public.student_guardians FROM anon;

-- ── 2. public.access_grant_events ────────────────────────────────────────────
ALTER TABLE public.access_grant_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow write access events" ON public.access_grant_events;
DROP POLICY IF EXISTS "Staff can view access events" ON public.access_grant_events;

REVOKE ALL ON TABLE public.access_grant_events FROM anon;

DROP POLICY IF EXISTS "age_staff_select" ON public.access_grant_events;
CREATE POLICY "age_staff_select" ON public.access_grant_events
  FOR SELECT TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "age_staff_insert" ON public.access_grant_events;
CREATE POLICY "age_staff_insert" ON public.access_grant_events
  FOR INSERT TO authenticated
  WITH CHECK (public.is_active_staff());

DROP POLICY IF EXISTS "age_service_role" ON public.access_grant_events;
CREATE POLICY "age_service_role" ON public.access_grant_events
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);
