-- ============================================================================
-- Migration: 20261230000005_create_shared_temp_session_rpc.sql
-- Description:
--   Add/ensure public.create_shared_temp_session(p_label, p_purpose,
--   p_ttl_minutes, p_max_uses) in migrations so active staff can create
--   shared temporary-access sessions in public.student_access_grants without
--   404 schema-cache errors.
-- ============================================================================

DROP FUNCTION IF EXISTS public.create_shared_temp_session(text, text, integer, integer);

CREATE OR REPLACE FUNCTION public.create_shared_temp_session(
  p_label text,
  p_purpose text DEFAULT 'both',
  p_ttl_minutes integer DEFAULT 240,
  p_max_uses integer DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token text;
  v_expires_at timestamptz;
  v_row public.student_access_grants;
BEGIN
  IF NOT public.is_active_staff() THEN
    RAISE EXCEPTION 'Forbidden: active staff access required' USING ERRCODE = '42501';
  END IF;

  IF p_ttl_minutes IS NULL OR p_ttl_minutes <= 0 THEN
    RAISE EXCEPTION 'Session duration must be greater than zero minutes' USING ERRCODE = '22023';
  END IF;

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_expires_at := now() + make_interval(mins => p_ttl_minutes);

  INSERT INTO public.student_access_grants (
    token,
    label,
    purpose,
    expires_at,
    is_shared,
    max_uses,
    use_count,
    is_active,
    status,
    created_by
  )
  VALUES (
    v_token,
    COALESCE(NULLIF(trim(p_label), ''), 'Student Registration Session'),
    COALESCE(NULLIF(trim(p_purpose), ''), 'both'),
    v_expires_at,
    true,
    p_max_uses,
    0,
    true,
    'pending',
    auth.uid()
  )
  RETURNING * INTO v_row;

  RETURN json_build_object(
    'grant_id', v_row.id,
    'token', v_row.token,
    'label', v_row.label,
    'purpose', v_row.purpose,
    'expires_at', v_row.expires_at,
    'max_uses', v_row.max_uses,
    'use_count', v_row.use_count,
    'is_active', v_row.is_active
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_shared_temp_session(text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_shared_temp_session(text, text, integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
