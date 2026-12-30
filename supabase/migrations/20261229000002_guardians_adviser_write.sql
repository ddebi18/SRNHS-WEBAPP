-- ============================================================================
-- Allow Section Advisers to INSERT/UPDATE guardians for their advised students
-- (Admins retain full ALL access including DELETE via guardians_admin_all)
-- ============================================================================

DROP POLICY IF EXISTS "guardians_write" ON public.guardians;
DROP POLICY IF EXISTS "guardians_admin_all" ON public.guardians;
CREATE POLICY "guardians_admin_all" ON public.guardians
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "guardians_adviser_insert" ON public.guardians;
CREATE POLICY "guardians_adviser_insert" ON public.guardians
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.students s
      WHERE s.id = student_id
        AND public.is_adviser_of_section(s.section_id)
    )
  );

DROP POLICY IF EXISTS "guardians_adviser_update" ON public.guardians;
CREATE POLICY "guardians_adviser_update" ON public.guardians
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.students s
      WHERE s.id = student_id
        AND public.is_adviser_of_section(s.section_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.students s
      WHERE s.id = student_id
        AND public.is_adviser_of_section(s.section_id)
    )
  );
