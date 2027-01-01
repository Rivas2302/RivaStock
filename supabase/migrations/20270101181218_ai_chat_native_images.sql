BEGIN;
CREATE TABLE public.ai_chat_image_links (
  job_id uuid PRIMARY KEY REFERENCES public.ai_jobs(id) ON DELETE CASCADE,
  owner_uid uuid NOT NULL,
  image_job_id uuid NOT NULL UNIQUE REFERENCES public.ai_teaching_media_jobs(id) ON DELETE CASCADE
);
ALTER TABLE public.ai_chat_image_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_chat_image_links FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.ai_chat_image_links TO service_role;

CREATE FUNCTION public.ai_send_chat_image_message(
  p_image uuid,p_idempotency_key uuid,p_provider text,p_input text,
  p_include_business_context boolean,p_include_project_context boolean,
  p_model_id text,p_reasoning_effort text,p_chat_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=auth.uid(); j ai_teaching_media_jobs%ROWTYPE; result jsonb; jid uuid; bytes bigint; mime text;
BEGIN
  IF own IS NULL OR omni_owner_for('admin') IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_provider NOT IN ('codex','claude') OR EXISTS(SELECT 1 FROM ai_chat_agent_bindings
    WHERE owner_uid=own AND chat_id=p_chat_id) THEN RAISE EXCEPTION 'Este chat no admite adjuntos visuales'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,928));
  SELECT * INTO j FROM ai_teaching_media_jobs WHERE id=p_image AND owner_uid=own AND kind='image'
    AND status='uploading' AND created_at>now()-interval '1 hour' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Imagen invlida o vencida'; END IF;
  SELECT (metadata->>'size')::bigint,metadata->>'mimetype' INTO bytes,mime FROM storage.objects
    WHERE bucket_id='ai-teaching-media' AND name=ai_teaching_media_path(own,j.id)
      AND coalesce(metadata->>'size','') ~ '^[0-9]{1,9}$';
  IF bytes IS NULL OR bytes NOT BETWEEN 1 AND 10485760 OR mime IS NULL
    OR mime NOT IN ('image/png','image/jpeg','image/webp') THEN RAISE EXCEPTION 'Imagen invlida'; END IF;
  result:=ai_send_chat_message(p_idempotency_key,p_provider,p_input,p_include_business_context,
    p_include_project_context,p_model_id,p_reasoning_effort,p_chat_id);
  jid:=(result->'job'->>'id')::uuid;
  IF jid IS NULL OR EXISTS(SELECT 1 FROM ai_chat_image_links WHERE job_id=jid) THEN
    RAISE EXCEPTION 'Solicitud ya utilizada';
  END IF;
  INSERT INTO ai_chat_image_links(job_id,owner_uid,image_job_id) VALUES(jid,own,j.id);
  UPDATE ai_teaching_media_jobs SET status='attached',updated_at=now() WHERE id=j.id;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_send_chat_image_message(uuid,uuid,text,text,boolean,boolean,text,text,uuid)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_send_chat_image_message(uuid,uuid,text,text,boolean,boolean,text,text,uuid) TO authenticated;

CREATE FUNCTION public.ai_chat_image_finish() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.status IN ('completed','failed','cancelled') AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE ai_teaching_media_jobs m SET status=CASE WHEN NEW.status='completed' THEN 'ready' ELSE 'failed' END,
      updated_at=now() FROM ai_chat_image_links l WHERE l.job_id=NEW.id AND l.owner_uid=NEW.user_id
      AND m.id=l.image_job_id AND m.owner_uid=NEW.user_id AND m.status='attached';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ai_chat_image_finish() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER ai_chat_image_finish AFTER UPDATE OF status ON public.ai_jobs
  FOR EACH ROW EXECUTE FUNCTION public.ai_chat_image_finish();
ALTER FUNCTION public.ai_teaching_media_cleanup(uuid[]) RENAME TO ai_teaching_media_cleanup_before_chat_images;
REVOKE ALL ON FUNCTION public.ai_teaching_media_cleanup_before_chat_images(uuid[]) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_media_cleanup(p_ids uuid[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF p_ids IS NULL THEN
    UPDATE ai_teaching_media_jobs m SET status='failed',updated_at=now()
      FROM ai_chat_image_links l JOIN ai_jobs j ON j.id=l.job_id AND j.user_id=l.owner_uid
      WHERE m.id=l.image_job_id AND m.owner_uid=l.owner_uid AND m.status='attached'
        AND m.created_at<now()-interval '1 hour';
  END IF;
  RETURN ai_teaching_media_cleanup_before_chat_images(p_ids);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_media_cleanup(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_media_cleanup(uuid[]) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
