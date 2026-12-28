-- Private, temporary audio/video inputs for the teaching chat. Extraction
-- produces an editable transcript only. Approval remains in the teaching flow.
BEGIN;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('ai-teaching-media','ai-teaching-media',false,16777216,ARRAY[
   'audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg','audio/webm',
   'video/mp4','video/webm','video/quicktime','application/octet-stream'])
 ON CONFLICT(id) DO UPDATE SET public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
CREATE TABLE ai_teaching_media_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('audio','video')),
 status text NOT NULL DEFAULT 'uploading' CHECK(status IN ('uploading','queued','processing','ready','failed','cancelled')),
 result text CHECK(result IS NULL OR length(result)<=1200), worker_id uuid, lease_until timestamptz,
 attempts integer NOT NULL DEFAULT 0, cleaned_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ai_teaching_media_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_teaching_media_jobs FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_teaching_media_jobs TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_teaching_media_jobs
 FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');
CREATE INDEX ai_teaching_media_queue ON ai_teaching_media_jobs(owner_uid,created_at) WHERE status IN ('queued','processing');
CREATE FUNCTION ai_teaching_media_path(p_owner uuid,p_id uuid) RETURNS text
 LANGUAGE sql IMMUTABLE AS $$ SELECT p_owner::text||'/'||p_id::text||'/input' $$;
REVOKE ALL ON FUNCTION ai_teaching_media_path(uuid,uuid) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION ai_teaching_media_upload_allowed(p_name text) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM ai_teaching_media_jobs j WHERE j.owner_uid=auth.uid()
   AND j.status='uploading' AND j.created_at>now()-interval '1 hour'
   AND ai_teaching_media_path(j.owner_uid,j.id)=p_name)
 $$;
REVOKE ALL ON FUNCTION ai_teaching_media_upload_allowed(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_teaching_media_upload_allowed(text) TO authenticated;
CREATE POLICY ai_teaching_media_insert ON storage.objects FOR INSERT TO authenticated
 WITH CHECK(bucket_id='ai-teaching-media' AND ai_teaching_media_upload_allowed(name));
CREATE FUNCTION ai_teaching_media_remove_allowed(p_name text) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM ai_teaching_media_jobs j WHERE j.owner_uid=auth.uid()
   AND j.status IN ('ready','failed','cancelled') AND ai_teaching_media_path(j.owner_uid,j.id)=p_name)
 $$;
REVOKE ALL ON FUNCTION ai_teaching_media_remove_allowed(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_teaching_media_remove_allowed(text) TO authenticated;
CREATE POLICY ai_teaching_media_remove_read ON storage.objects FOR SELECT TO authenticated
 USING(bucket_id='ai-teaching-media' AND ai_teaching_media_remove_allowed(name));
CREATE POLICY ai_teaching_media_remove ON storage.objects FOR DELETE TO authenticated
 USING(bucket_id='ai-teaching-media' AND ai_teaching_media_remove_allowed(name));

CREATE FUNCTION ai_teaching_media_manage(p_action text,p_id uuid DEFAULT NULL,p_kind text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); j ai_teaching_media_jobs%ROWTYPE; bytes bigint;
BEGIN
 IF own IS NULL OR auth.uid() IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
 PERFORM business_require_active(own);
 IF NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'Módulo no disponible'; END IF;
 IF p_action='create' THEN
   IF p_kind NOT IN ('audio','video') OR p_kind IS NULL THEN RAISE EXCEPTION 'Tipo inválido'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(own::text,928));
   IF (SELECT count(*) FROM ai_teaching_media_jobs WHERE owner_uid=own AND status IN ('uploading','queued','processing'))>=3
     OR (SELECT count(*) FROM ai_teaching_media_jobs WHERE owner_uid=own AND created_at>now()-interval '1 hour')>=20
     THEN RAISE EXCEPTION 'Límite de archivos alcanzado'; END IF;
   INSERT INTO ai_teaching_media_jobs(owner_uid,kind) VALUES(own,p_kind) RETURNING * INTO j;
 ELSE
   SELECT * INTO j FROM ai_teaching_media_jobs WHERE owner_uid=own AND id=p_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Archivo inválido'; END IF;
   IF p_action='queue' THEN
     IF j.status<>'uploading' OR j.created_at<now()-interval '1 hour' THEN RAISE EXCEPTION 'Carga vencida'; END IF;
     SELECT (metadata->>'size')::bigint INTO bytes FROM storage.objects
       WHERE bucket_id='ai-teaching-media' AND name=ai_teaching_media_path(own,j.id)
         AND coalesce(metadata->>'size','') ~ '^[0-9]{1,9}$';
     IF bytes IS NULL OR bytes NOT BETWEEN 1 AND 16777216 THEN RAISE EXCEPTION 'Archivo inválido'; END IF;
     UPDATE ai_teaching_media_jobs SET status='queued',updated_at=now() WHERE id=j.id RETURNING * INTO j;
   ELSIF p_action='cancel' THEN
     IF j.status IN ('uploading','queued','processing') THEN
       UPDATE ai_teaching_media_jobs SET status='cancelled',worker_id=NULL,lease_until=NULL,updated_at=now()
         WHERE id=j.id RETURNING * INTO j;
     END IF;
   ELSIF p_action IS DISTINCT FROM 'status' THEN RAISE EXCEPTION 'Acción inválida'; END IF;
 END IF;
 RETURN jsonb_build_object('id',j.id,'status',j.status,'text',j.result,'path',ai_teaching_media_path(own,j.id));
END $$;
REVOKE ALL ON FUNCTION ai_teaching_media_manage(text,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_teaching_media_manage(text,uuid,text) TO authenticated;

CREATE FUNCTION ai_teaching_media_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_text text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j ai_teaching_media_jobs%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
   THEN RAISE EXCEPTION 'Worker inválido'; END IF;
 PERFORM business_require_active(p_owner);
 IF NOT business_module_enabled(p_owner,'ai') THEN RAISE EXCEPTION 'Módulo no disponible'; END IF;
 IF p_action='claim' THEN
   UPDATE ai_teaching_media_jobs SET status=CASE WHEN attempts>=2 THEN 'failed' ELSE 'queued' END,
     worker_id=NULL,lease_until=NULL,updated_at=now()
     WHERE owner_uid=p_owner AND status='processing' AND lease_until<now();
   SELECT * INTO j FROM ai_teaching_media_jobs WHERE owner_uid=p_owner AND status='queued'
     AND created_at>now()-interval '1 hour' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN RETURN NULL; END IF;
   UPDATE ai_teaching_media_jobs SET status='processing',worker_id=p_worker,attempts=attempts+1,
     lease_until=now()+interval '10 minutes',updated_at=now() WHERE id=j.id RETURNING * INTO j;
   RETURN jsonb_build_object('id',j.id,'kind',j.kind,'path',ai_teaching_media_path(p_owner,j.id));
 END IF;
 IF p_action NOT IN ('complete','fail') OR p_action IS NULL THEN RAISE EXCEPTION 'Acción inválida'; END IF;
 SELECT * INTO j FROM ai_teaching_media_jobs WHERE owner_uid=p_owner AND id=p_id AND status='processing'
   AND worker_id=p_worker AND lease_until>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Trabajo vencido o cancelado'; END IF;
 IF p_action='complete' AND length(btrim(coalesce(p_text,''))) NOT BETWEEN 1 AND 1200 THEN RAISE EXCEPTION 'Texto inválido'; END IF;
 UPDATE ai_teaching_media_jobs SET status=CASE WHEN p_action='complete' THEN 'ready' ELSE 'failed' END,
   result=CASE WHEN p_action='complete' THEN btrim(p_text) ELSE NULL END,worker_id=NULL,lease_until=NULL,updated_at=now()
   WHERE id=j.id;
 RETURN jsonb_build_object('path',ai_teaching_media_path(p_owner,j.id));
END $$;
REVOKE ALL ON FUNCTION ai_teaching_media_worker(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_teaching_media_worker(text,uuid,uuid,uuid,text) TO service_role;

-- Storage objects are removed through the Storage API by the dispatcher.
CREATE FUNCTION ai_teaching_media_cleanup(p_ids uuid[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_result jsonb;
BEGIN
 IF p_ids IS NOT NULL THEN
   UPDATE ai_teaching_media_jobs SET cleaned_at=now(),result=CASE WHEN status='ready' THEN result ELSE NULL END
     WHERE id=ANY(p_ids) AND status IN ('ready','failed','cancelled');
   RETURN '[]';
 END IF;
 UPDATE ai_teaching_media_jobs SET status='cancelled',worker_id=NULL,lease_until=NULL,updated_at=now()
   WHERE status IN ('uploading','queued','processing') AND created_at<now()-interval '1 hour';
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'path',ai_teaching_media_path(owner_uid,id))),'[]') INTO v_result
   FROM (SELECT id,owner_uid FROM ai_teaching_media_jobs WHERE cleaned_at IS NULL AND status IN ('ready','failed','cancelled')
     ORDER BY created_at LIMIT 100) x;
 DELETE FROM ai_teaching_media_jobs WHERE cleaned_at<now()-interval '1 day';
 RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION ai_teaching_media_cleanup(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_teaching_media_cleanup(uuid[]) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
