-- Private files are scoped to a single business and conversation.
INSERT INTO storage.buckets(id,name,public,file_size_limit)
  VALUES ('omni-private-media','omni-private-media',false,26214400);
CREATE TABLE public.omni_media_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  storage_path text NOT NULL UNIQUE,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 180),
  mime text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 26214400),
  kind text NOT NULL CHECK (kind IN ('image','audio','video','file','sticker')),
  voice_note boolean NOT NULL DEFAULT false CHECK (NOT voice_note OR kind = 'audio'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ready')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_uid,conversation_id) REFERENCES public.omni_conversations(owner_uid,id) ON DELETE CASCADE,
  UNIQUE(owner_uid,conversation_id,id)
);
ALTER TABLE public.omni_media_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_media_uploads FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.omni_media_uploads TO service_role;
ALTER TABLE public.omni_outbox ADD COLUMN media_id uuid;
ALTER TABLE public.omni_outbox ADD CONSTRAINT omni_outbox_media_fk
  FOREIGN KEY (owner_uid,conversation_id,media_id) REFERENCES public.omni_media_uploads(owner_uid,conversation_id,id);
CREATE UNIQUE INDEX omni_outbox_media_unique ON public.omni_outbox(media_id) WHERE media_id IS NOT NULL;
ALTER TABLE public.omni_outbox DROP CONSTRAINT omni_outbox_body_check;
ALTER TABLE public.omni_outbox ADD CONSTRAINT omni_outbox_body_check
  CHECK (length(btrim(body)) BETWEEN 1 AND 4000 OR (media_id IS NOT NULL AND body = ''));

CREATE FUNCTION public.omni_media_attachment(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT jsonb_build_array(jsonb_build_object('index',0,'type',kind,'mediaId',id,'filename',filename))
    FROM omni_media_uploads WHERE id = p_id AND state = 'ready'),'[]'::jsonb);
$$;
REVOKE ALL ON FUNCTION public.omni_media_attachment(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_media_attachment(uuid) TO service_role;

CREATE FUNCTION public.omni_queue_media(p_conversation uuid, p_media uuid, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE own uuid := omni_owner_for('write'); actor uuid := auth.uid(); o omni_outbox%ROWTYPE;
BEGIN
  IF own IS NULL OR p_key IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM 1 FROM omni_conversations WHERE id = p_conversation AND owner_uid = own FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversación inexistente'; END IF;
  SELECT * INTO o FROM omni_outbox WHERE owner_uid = own AND request_key = p_key;
  IF FOUND THEN
    IF o.conversation_id <> p_conversation OR o.media_id IS DISTINCT FROM p_media THEN RAISE EXCEPTION 'Clave reutilizada'; END IF;
    RETURN jsonb_build_object('outbox_id',o.id,'status',o.status);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM omni_media_uploads WHERE id = p_media AND owner_uid = own
    AND conversation_id = p_conversation AND state = 'ready' AND created_at > now() - interval '24 hours') THEN RAISE EXCEPTION 'Archivo inválido'; END IF;
  UPDATE omni_conversations SET control = 'human', version = version + 1 WHERE id = p_conversation;
  UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = p_conversation AND status <> 'invalid';
  INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body,media_id)
    VALUES(own,p_conversation,actor,p_key,'',p_media) RETURNING * INTO o;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,'send_media',p_conversation::text);
  RETURN jsonb_build_object('outbox_id',o.id,'status',o.status);
END;
$$;
REVOKE ALL ON FUNCTION public.omni_queue_media(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_queue_media(uuid,uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.omni_outbox_claim(p_owner uuid, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o omni_outbox%ROWTYPE; c omni_conversations%ROWTYPE; a omni_connections%ROWTYPE;
BEGIN
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM omni_conversations WHERE id = o.conversation_id AND owner_uid = p_owner FOR UPDATE;
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner FOR UPDATE;
  UPDATE omni_outbox SET status = 'uncertain', error_code = 'lease_expired', lease_until = NULL
    WHERE conversation_id = c.id AND status = 'sending' AND lease_until < now();
  SELECT * INTO o FROM omni_outbox WHERE id = p_id;
  IF o.status NOT IN ('pending','retry') OR o.available_at > now() THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM omni_outbox WHERE conversation_id = c.id AND id <> o.id AND status IN ('sending','uncertain')) THEN RETURN NULL; END IF;
  SELECT * INTO a FROM omni_connections WHERE id = c.connection_id AND owner_uid = p_owner;
  IF a.status <> 'connected' OR NOT EXISTS (
    SELECT 1 FROM omni_messages WHERE conversation_id = c.id AND direction = 'incoming'
      AND status <> 'deleted' AND occurred_at > now() - interval '24 hours'
  ) THEN
    UPDATE omni_outbox SET status = 'failed', error_code = 'window_or_connection' WHERE id = o.id;
    RETURN NULL;
  END IF;
  IF o.attempts >= 5 THEN
    UPDATE omni_outbox SET status = 'failed', error_code = 'retry_limit' WHERE id = o.id;
    RETURN NULL;
  END IF;
  UPDATE omni_outbox SET status = 'sending', attempts = attempts + 1, lease_until = now() + CASE WHEN o.media_id IS NULL THEN interval '30 seconds' ELSE interval '120 seconds' END
    WHERE id = o.id;
  RETURN jsonb_build_object('id',o.id,'body',o.body,'conversationId',c.external_id,'accountId',a.account_id,'key',o.request_key,'mediaId',o.media_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.omni_outbox_finish(p_owner uuid, p_id uuid, p_status text, p_message text DEFAULT NULL,
  p_code text DEFAULT NULL, p_delay integer DEFAULT 0)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o omni_outbox%ROWTYPE;
BEGIN
  IF p_status NOT IN ('accepted','uncertain','failed','retry') THEN RAISE EXCEPTION 'Estado inválido'; END IF;
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner AND status = 'sending' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_status = 'accepted' AND (p_message IS NULL OR length(p_message) NOT BETWEEN 1 AND 200) THEN
    p_status := 'uncertain'; p_code := 'missing_message_id';
  END IF;
  UPDATE omni_outbox SET status = p_status, provider_message_id = p_message, error_code = left(p_code,80),
    lease_until = NULL, available_at = now() + make_interval(secs => least(greatest(p_delay,0),3600)) WHERE id = o.id;
  IF p_status = 'accepted' THEN
    INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,attachments,status,occurred_at,updated_at)
      VALUES(o.owner_uid,o.conversation_id,p_message,'outgoing',nullif(o.body,''),public.omni_media_attachment(o.media_id),'sent',now(),now())
      ON CONFLICT(conversation_id,external_id) DO UPDATE SET attachments = CASE
        WHEN jsonb_array_length(omni_messages.attachments) = 0 THEN EXCLUDED.attachments ELSE omni_messages.attachments END;
    UPDATE omni_conversations SET last_at = greatest(last_at,now()) WHERE id = o.conversation_id;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(o.owner_uid,o.actor_uid,'outbox_'||p_status,o.id::text);
END;
$$;

CREATE OR REPLACE FUNCTION public.omni_outbox_reconcile(p_owner uuid, p_id uuid, p_message text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o omni_outbox%ROWTYPE;
BEGIN
  IF p_message IS NULL OR length(p_message) NOT BETWEEN 1 AND 200 THEN RETURN false; END IF;
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner AND status = 'uncertain' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE omni_outbox SET status = 'accepted', provider_message_id = p_message, error_code = NULL WHERE id = o.id;
  INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,attachments,status,occurred_at,updated_at)
    VALUES(o.owner_uid,o.conversation_id,p_message,'outgoing',nullif(o.body,''),public.omni_media_attachment(o.media_id),'sent',o.created_at,now())
    ON CONFLICT(conversation_id,external_id) DO UPDATE SET attachments = CASE
      WHEN jsonb_array_length(omni_messages.attachments) = 0 THEN EXCLUDED.attachments ELSE omni_messages.attachments END;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(o.owner_uid,o.actor_uid,'outbox_reconciled',o.id::text);
  RETURN true;
END;
$$;


CREATE FUNCTION public.omni_media_cleanup_candidates() RETURNS TABLE(id uuid, storage_path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
 SELECT m.id,m.storage_path FROM omni_media_uploads m WHERE m.created_at < now() - interval '24 hours'
 AND NOT EXISTS (SELECT 1 FROM omni_outbox o WHERE o.media_id = m.id) ORDER BY m.created_at LIMIT 50;
$$;
REVOKE ALL ON FUNCTION public.omni_media_cleanup_candidates() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_media_cleanup_candidates() TO service_role;
