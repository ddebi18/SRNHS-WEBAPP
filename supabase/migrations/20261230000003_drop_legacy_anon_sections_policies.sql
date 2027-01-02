-- ============================================================================
-- Migration: 20261230000003_drop_legacy_anon_sections_policies.sql
-- Description:
--   Drop legacy anonymous/public policies on public.sections
--   (anon_read_sections, anon_write_sections, anon_update_sections,
--   anon_delete_sections) so unauthenticated callers cannot read, insert,
--   update, or delete sections. Authenticated staff/admin access remains
--   covered by sec_authenticated_select / sec_admin_write.
-- ============================================================================

DROP POLICY IF EXISTS "anon_read_sections" ON public.sections;
DROP POLICY IF EXISTS "anon_write_sections" ON public.sections;
DROP POLICY IF EXISTS "anon_update_sections" ON public.sections;
DROP POLICY IF EXISTS "anon_delete_sections" ON public.sections;
