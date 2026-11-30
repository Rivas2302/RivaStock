BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('catalog-media', 'catalog-media', true, 52428800, ARRAY['video/mp4', 'video/webm'])
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    public = true,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS catalog_media_public_select ON storage.objects;
CREATE POLICY catalog_media_public_select ON storage.objects
  FOR SELECT TO public
  USING (bucket_id = 'catalog-media');

DROP POLICY IF EXISTS catalog_media_config_insert ON storage.objects;
CREATE POLICY catalog_media_config_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'catalog-media'
    AND public.get_owner_uid(auth.uid())::text = (storage.foldername(name))[1]
    AND public.has_permission(auth.uid(), 'config', 'write')
  );

DROP POLICY IF EXISTS catalog_media_config_update ON storage.objects;
CREATE POLICY catalog_media_config_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'catalog-media'
    AND public.get_owner_uid(auth.uid())::text = (storage.foldername(name))[1]
    AND public.has_permission(auth.uid(), 'config', 'write')
  )
  WITH CHECK (
    bucket_id = 'catalog-media'
    AND public.get_owner_uid(auth.uid())::text = (storage.foldername(name))[1]
    AND public.has_permission(auth.uid(), 'config', 'write')
  );

DROP POLICY IF EXISTS catalog_media_config_delete ON storage.objects;
CREATE POLICY catalog_media_config_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'catalog-media'
    AND public.get_owner_uid(auth.uid())::text = (storage.foldername(name))[1]
    AND public.has_permission(auth.uid(), 'config', 'write')
  );

CREATE OR REPLACE FUNCTION public.storage_upload_check(p_bucket text, p_bytes bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_owner uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado'; END IF;
  v_owner := get_owner_uid(v_uid);
  IF p_bucket IS NULL OR p_bucket NOT IN ('assets', 'supplier-order-documents', 'catalog-media') THEN
    RAISE EXCEPTION 'Bucket no permitido';
  END IF;
  IF business_status(v_owner) = 'suspended' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'suspended');
  END IF;
  IF NOT platform_cloud_upload_allowed(p_bytes) THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'project_storage_full');
  END IF;
  RETURN jsonb_build_object('allowed', true);
END;
$$;

REVOKE ALL ON FUNCTION public.storage_upload_check(text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.storage_upload_check(text, bigint) TO authenticated;

COMMIT;
