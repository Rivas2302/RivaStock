-- Quoted replies and forwarding for the omnichannel inbox.
ALTER TABLE public.omni_messages
  ADD COLUMN platform_message_id text,
  ADD COLUMN reply_to_external_id text,
  ADD COLUMN reply_preview jsonb,
  ADD COLUMN forwarded boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT omni_messages_platform_id_length CHECK (platform_message_id IS NULL OR length(platform_message_id) BETWEEN 1 AND 200),
  ADD CONSTRAINT omni_messages_reply_id_length CHECK (reply_to_external_id IS NULL OR length(reply_to_external_id) BETWEEN 1 AND 200);
ALTER TABLE public.omni_outbox
  ADD COLUMN reply_to_external_id text,
  ADD COLUMN reply_to_platform_id text,
  ADD COLUMN reply_preview jsonb,
  ADD COLUMN forwarded boolean NOT NULL DEFAULT false,
  ADD COLUMN forward_group uuid,
  ADD COLUMN forward_order integer;
CREATE INDEX omni_messages_platform_lookup ON public.omni_messages(conversation_id,platform_message_id)
  WHERE platform_message_id IS NOT NULL;
CREATE TABLE public.omni_forward_requests (
  owner_uid uuid NOT NULL, request_key uuid NOT NULL, source_id uuid NOT NULL,
  destination_id uuid NOT NULL, outbox_ids uuid[] NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,request_key)
);
ALTER TABLE public.omni_forward_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_forward_requests FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.omni_forward_requests TO service_role;

CREATE FUNCTION public.omni_message_preview(m public.omni_messages) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
 SELECT jsonb_build_object('id',m.id,'body',CASE WHEN m.status = 'deleted' THEN NULL ELSE left(m.body,180) END,
   'kind',CASE WHEN m.status = 'deleted' THEN 'deleted' ELSE coalesce(m.attachments->0->>'type','text') END)
$$;
CREATE FUNCTION public.omni_resolve_quote() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE target omni_messages%ROWTYPE;
BEGIN
  IF NEW.reply_to_external_id IS NOT NULL AND NEW.reply_preview IS NULL THEN
    SELECT * INTO target FROM omni_messages WHERE owner_uid = NEW.owner_uid AND conversation_id = NEW.conversation_id
      AND (external_id = NEW.reply_to_external_id OR platform_message_id = NEW.reply_to_external_id)
      AND id <> NEW.id ORDER BY (external_id = NEW.reply_to_external_id) DESC LIMIT 1;
    IF FOUND THEN NEW.reply_preview := omni_message_preview(target); END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_resolve_quote BEFORE INSERT OR UPDATE OF reply_to_external_id ON public.omni_messages
  FOR EACH ROW EXECUTE FUNCTION public.omni_resolve_quote();
CREATE FUNCTION public.omni_refresh_quotes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE omni_messages SET reply_preview = omni_message_preview(NEW)
   WHERE owner_uid = NEW.owner_uid AND conversation_id = NEW.conversation_id AND id <> NEW.id
     AND (reply_to_external_id = NEW.external_id OR
       (NEW.platform_message_id IS NOT NULL AND reply_to_external_id = NEW.platform_message_id));
  RETURN NEW;
END $$;
CREATE TRIGGER omni_refresh_quotes AFTER INSERT OR UPDATE OF body,status,platform_message_id ON public.omni_messages
  FOR EACH ROW EXECUTE FUNCTION public.omni_refresh_quotes();
REVOKE ALL ON FUNCTION public.omni_message_preview(public.omni_messages), public.omni_resolve_quote(), public.omni_refresh_quotes() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.omni_queue_reply(p_conversation uuid,p_target uuid,p_body text,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE own uuid := omni_owner_for('write'); actor uuid := auth.uid();
  target omni_messages%ROWTYPE; o omni_outbox%ROWTYPE; channel_name text; msg text := btrim(p_body);
BEGIN
  IF own IS NULL OR p_key IS NULL OR msg IS NULL OR length(msg) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Mensaje inválido'; END IF;
  PERFORM 1 FROM omni_conversations WHERE id = p_conversation AND owner_uid = own FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversación inexistente'; END IF;
  SELECT * INTO target FROM omni_messages WHERE id = p_target AND owner_uid = own AND conversation_id = p_conversation AND status <> 'deleted';
  IF NOT FOUND THEN RAISE EXCEPTION 'Mensaje inexistente'; END IF;
  SELECT a.channel INTO channel_name FROM omni_conversations c JOIN omni_connections a ON a.id = c.connection_id AND a.owner_uid = own WHERE c.id = p_conversation;
  IF (channel_name = 'instagram' AND length(msg) > 760) OR
     ((channel_name <> 'whatsapp' OR coalesce(target.platform_message_id,target.external_id) NOT LIKE 'wamid.%') AND length(msg) > 3700) THEN RAISE EXCEPTION 'Respuesta demasiado larga para este canal'; END IF;
  SELECT * INTO o FROM omni_outbox WHERE owner_uid = own AND request_key = p_key;
  IF FOUND THEN
    IF o.conversation_id <> p_conversation OR o.body <> msg OR o.reply_to_external_id IS DISTINCT FROM target.external_id
      THEN RAISE EXCEPTION 'Clave reutilizada'; END IF;
    RETURN jsonb_build_object('outbox_id',o.id,'status',o.status);
  END IF;
  UPDATE omni_conversations SET control = 'human', version = version + 1 WHERE id = p_conversation;
  UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = p_conversation AND status <> 'invalid';
  INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body,reply_to_external_id,reply_to_platform_id,reply_preview)
   VALUES(own,p_conversation,actor,p_key,msg,target.external_id,coalesce(target.platform_message_id,
     CASE WHEN target.external_id LIKE 'wamid.%' THEN target.external_id END),omni_message_preview(target)) RETURNING * INTO o;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,'send_reply',p_conversation::text);
  RETURN jsonb_build_object('outbox_id',o.id,'status',o.status);
END $$;
REVOKE ALL ON FUNCTION public.omni_queue_reply(uuid,uuid,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.omni_queue_reply(uuid,uuid,text,uuid) TO authenticated;

-- Media is copied and checked by the authenticated Edge Function before this service-only transaction.
CREATE FUNCTION public.omni_queue_forward(p_owner uuid,p_actor uuid,p_source uuid,p_destination uuid,p_key uuid,p_media uuid[]) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m omni_messages%ROWTYPE; old_req omni_forward_requests%ROWTYPE; ids uuid[] := '{}';
  out_id uuid; mid uuid; n integer := 0; att jsonb;
BEGIN
  IF p_owner IS NULL OR p_actor IS NULL OR p_key IS NULL OR p_media IS NULL OR cardinality(p_media) > 20 THEN RAISE EXCEPTION 'Solicitud inválida'; END IF;
  PERFORM 1 FROM omni_conversations WHERE owner_uid = p_owner AND id = p_destination FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Destino inexistente'; END IF;
  SELECT * INTO old_req FROM omni_forward_requests WHERE owner_uid = p_owner AND request_key = p_key;
  IF FOUND THEN
    IF old_req.source_id <> p_source OR old_req.destination_id <> p_destination THEN RAISE EXCEPTION 'Clave reutilizada'; END IF;
    RETURN old_req.outbox_ids;
  END IF;
  SELECT * INTO m FROM omni_messages WHERE id = p_source AND owner_uid = p_owner AND status <> 'deleted' FOR SHARE;
  IF NOT FOUND OR length(coalesce(m.body,'')) > 4000 OR jsonb_array_length(m.attachments) <> cardinality(p_media)
    OR (nullif(btrim(m.body),'') IS NULL AND cardinality(p_media) = 0) THEN RAISE EXCEPTION 'Mensaje no reenviable'; END IF;
  FOR att IN SELECT value FROM jsonb_array_elements(m.attachments) LOOP
    IF coalesce(att->>'type','') NOT IN ('image','audio','video','file','sticker') THEN RAISE EXCEPTION 'Adjunto no reenviable'; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT id) FROM omni_media_uploads WHERE owner_uid = p_owner AND conversation_id = p_destination
    AND id = ANY(p_media) AND state = 'ready' AND created_at > now() - interval '24 hours') <> cardinality(p_media)
    THEN RAISE EXCEPTION 'Adjunto inválido'; END IF;
  UPDATE omni_conversations SET control = 'human', version = version + 1 WHERE id = p_destination;
  UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = p_destination AND status <> 'invalid';
  IF nullif(btrim(m.body),'') IS NOT NULL THEN
    INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body,forwarded,forward_group,forward_order)
      VALUES(p_owner,p_destination,p_actor,p_key,m.body,true,p_key,n) RETURNING id INTO out_id;
    ids := array_append(ids,out_id); n := n + 1;
  END IF;
  FOREACH mid IN ARRAY p_media LOOP
    INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body,media_id,forwarded,forward_group,forward_order)
      VALUES(p_owner,p_destination,p_actor,CASE WHEN n = 0 THEN p_key ELSE gen_random_uuid() END,'',mid,true,p_key,n) RETURNING id INTO out_id;
    ids := array_append(ids,out_id); n := n + 1;
  END LOOP;
  INSERT INTO omni_forward_requests(owner_uid,request_key,source_id,destination_id,outbox_ids) VALUES(p_owner,p_key,p_source,p_destination,ids);
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(p_owner,p_actor,'forward',p_destination::text);
  RETURN ids;
END $$;
REVOKE ALL ON FUNCTION public.omni_queue_forward(uuid,uuid,uuid,uuid,uuid,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_queue_forward(uuid,uuid,uuid,uuid,uuid,uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.omni_ingest(p_event jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c omni_connections%ROWTYPE;
  conv omni_conversations%ROWTYPE;
  typ text := p_event->>'type';
  eid text := p_event->>'id';
  mid text := p_event->>'messageId';
  ext text := p_event->>'conversationId';
  at_time timestamptz := (p_event->>'createdAt')::timestamptz;
  msg_status text;
  is_inbound boolean;
  window_start timestamptz;
  inserted integer;
BEGIN
  SELECT * INTO c FROM omni_connections WHERE account_id = p_event->>'accountId'
    AND channel = p_event->>'channel' AND status = 'connected';
  IF NOT FOUND OR (p_event->>'profileId' IS NOT NULL AND c.profile_id <> p_event->>'profileId') THEN
    RETURN 'unrouted';
  END IF;
  IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = c.owner_uid AND retention_enabled
    AND at_time < now() - make_interval(days => retention_days)) THEN RETURN 'expired'; END IF;
  INSERT INTO omni_events(event_id, owner_uid, connection_id, event_type, message_id, conversation_external_id, occurred_at, pending_edit)
    VALUES(eid,c.owner_uid,c.id,typ,mid,ext,at_time,CASE WHEN typ = 'message.edited' THEN p_event->>'text' END) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN RETURN 'duplicate'; END IF;
  IF (p_event->>'test')::boolean IS TRUE THEN RETURN 'test'; END IF;
  IF typ NOT IN ('message.received','message.sent','message.edited','message.deleted',
    'message.delivered','message.read','message.failed','conversation.started','conversation.control_changed') THEN
    RETURN 'ignored';
  END IF;
  IF ext IS NULL THEN RETURN 'ignored'; END IF;
  -- Serialize all state changes for this conversation, including first creation.
  PERFORM pg_advisory_xact_lock(hashtextextended(c.id::text || ':' || ext, 0));
  SELECT * INTO conv FROM omni_conversations WHERE connection_id = c.id AND external_id = ext FOR UPDATE;
  is_inbound := typ = 'message.received' AND p_event->>'direction' = 'incoming'
    AND COALESCE((p_event->>'standby')::boolean, false) = false
    AND at_time >= now() - interval '5 minutes'
    AND (conv.id IS NULL OR at_time >= conv.last_at);
  IF conv.id IS NULL THEN
    IF typ NOT IN ('message.received','message.sent','conversation.started') THEN RETURN 'recorded'; END IF;
    INSERT INTO omni_conversations(owner_uid,connection_id,external_id,contact_name,last_at)
      VALUES(c.owner_uid,c.id,ext,COALESCE(p_event->>'senderName',''),at_time) RETURNING * INTO conv;
  END IF;
  -- Only inbound messages and conversation starts can identify the customer.
  IF typ = 'conversation.started' OR (typ = 'message.received' AND p_event->>'direction' = 'incoming') THEN
    UPDATE omni_conversations SET
      contact_name = coalesce(nullif(left(btrim(p_event->>'senderName'),160),''),contact_name),
      contact_phone = CASE WHEN c.channel = 'whatsapp' AND p_event->>'contactPhone' ~ '^\+[1-9][0-9]{7,14}$'
        THEN p_event->>'contactPhone' ELSE contact_phone END
      WHERE id = conv.id;
  END IF;
  IF typ = 'conversation.control_changed' THEN
    UPDATE omni_conversations SET control = 'human', version = version + 1 WHERE id = conv.id;
    UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = conv.id AND status <> 'invalid';
    RETURN 'recorded';
  END IF;
  IF typ IN ('message.received','message.sent') AND mid IS NOT NULL THEN
    msg_status := CASE WHEN typ = 'message.received' AND p_event->>'direction' = 'incoming' THEN 'received' ELSE 'sent' END;
    INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,attachments,status,occurred_at,updated_at,platform_message_id,reply_to_external_id)
      VALUES(c.owner_uid,conv.id,mid,
        CASE WHEN typ = 'message.received' THEN COALESCE(p_event->>'direction','incoming') ELSE 'outgoing' END,
        p_event->>'text',COALESCE(p_event->'attachments','[]'),msg_status,at_time,at_time,
        CASE WHEN length(p_event->>'platformMessageId') BETWEEN 1 AND 200 THEN p_event->>'platformMessageId' END,
        CASE WHEN length(p_event->>'quotedMessageId') BETWEEN 1 AND 200 THEN p_event->>'quotedMessageId' END)
      ON CONFLICT(conversation_id,external_id) DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    IF inserted = 0 THEN
      IF length(p_event->>'platformMessageId') BETWEEN 1 AND 200 THEN
        UPDATE omni_messages SET platform_message_id = p_event->>'platformMessageId'
          WHERE conversation_id = conv.id AND external_id = mid AND platform_message_id IS NULL;
      END IF;
      RETURN 'recorded';
    END IF;
    -- Apply status events that arrived before the message.
    SELECT CASE event_type WHEN 'message.read' THEN 'read' WHEN 'message.delivered' THEN 'delivered'
      WHEN 'message.failed' THEN 'failed' WHEN 'message.deleted' THEN 'deleted' END INTO msg_status
      FROM omni_events WHERE connection_id = c.id AND conversation_external_id = ext AND message_id = mid
        AND event_type IN ('message.read','message.delivered','message.failed','message.deleted')
      ORDER BY CASE event_type WHEN 'message.deleted' THEN 4 WHEN 'message.read' THEN 3
        WHEN 'message.delivered' THEN 2 ELSE 1 END DESC, occurred_at DESC LIMIT 1;
    IF msg_status IS NOT NULL THEN
      UPDATE omni_messages SET status = msg_status, body = CASE WHEN msg_status = 'deleted' THEN NULL ELSE body END
        WHERE conversation_id = conv.id AND external_id = mid;
    END IF;
    IF msg_status IS DISTINCT FROM 'deleted' THEN
      UPDATE omni_messages m SET body = e.pending_edit, edited_at = e.occurred_at
        FROM (SELECT pending_edit,occurred_at FROM omni_events WHERE connection_id = c.id
          AND conversation_external_id = ext AND message_id = mid AND event_type = 'message.edited'
          AND pending_edit IS NOT NULL AND occurred_at >= at_time ORDER BY occurred_at DESC LIMIT 1) e
        WHERE m.conversation_id = conv.id AND m.external_id = mid;
    END IF;
    UPDATE omni_events SET pending_edit = NULL WHERE connection_id = c.id
      AND conversation_external_id = ext AND message_id = mid AND pending_edit IS NOT NULL;
    -- Explicit server-side backfill never starts a new turn or changes operator control.
    IF COALESCE((p_event->>'historical')::boolean, false) THEN
      UPDATE omni_conversations SET last_at = greatest(last_at,at_time) WHERE id = conv.id;
      RETURN 'recorded';
    END IF;
    IF typ = 'message.received' AND p_event->>'direction' = 'incoming' AND NOT is_inbound
      AND NOT COALESCE((p_event->>'standby')::boolean,false) THEN RETURN 'recorded'; END IF;
    UPDATE omni_conversations SET last_at = greatest(last_at,at_time), version = version + 1,
      unread = unread + CASE WHEN typ = 'message.received' THEN 1 ELSE 0 END,
      control = CASE WHEN typ = 'message.sent' OR p_event->>'direction' = 'outgoing'
        OR COALESCE((p_event->>'standby')::boolean,false) THEN 'human' ELSE control END
      WHERE id = conv.id RETURNING * INTO conv;
    SELECT min(window_started_at) INTO window_start FROM omni_suggestions
      WHERE conversation_id = conv.id AND status IN ('pending','processing')
        AND window_started_at > now() - interval '10 seconds';
    UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = conv.id AND status <> 'invalid';
    IF is_inbound AND conv.control = 'suggest'
      AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = c.owner_uid AND suggestions_enabled) THEN
      window_start := COALESCE(window_start,now());
      INSERT INTO omni_suggestions(owner_uid,conversation_id,version,window_started_at,available_at)
        VALUES(c.owner_uid,conv.id,conv.version,window_start,least(now() + interval '3 seconds',window_start + interval '10 seconds'))
        ON CONFLICT DO NOTHING;
    END IF;
  ELSIF mid IS NOT NULL AND typ IN ('message.edited','message.deleted','message.delivered','message.read','message.failed') THEN
    msg_status := CASE typ WHEN 'message.deleted' THEN 'deleted' WHEN 'message.delivered' THEN 'delivered'
      WHEN 'message.read' THEN 'read' WHEN 'message.failed' THEN 'failed' END;
    UPDATE omni_messages SET
      body = CASE WHEN typ = 'message.deleted' OR status = 'deleted' THEN NULL
        WHEN typ = 'message.edited' THEN p_event->>'text' ELSE body END,
      status = CASE WHEN typ = 'message.deleted' THEN 'deleted'
        WHEN status = 'deleted' THEN status WHEN typ = 'message.read' THEN 'read'
        WHEN typ = 'message.delivered' AND status <> 'read' THEN 'delivered'
        WHEN typ = 'message.failed' AND status NOT IN ('read','delivered') THEN 'failed' ELSE status END,
      updated_at = greatest(updated_at,at_time),
      edited_at = CASE WHEN typ = 'message.edited' THEN at_time ELSE edited_at END
      WHERE conversation_id = conv.id AND external_id = mid
        AND (typ <> 'message.edited' OR (status <> 'deleted' AND coalesce(edited_at,occurred_at) <= at_time));
    IF FOUND THEN
      UPDATE omni_events SET pending_edit = NULL WHERE event_id = eid;
    END IF;
    IF typ IN ('message.edited','message.deleted') THEN
      UPDATE omni_conversations SET version = version + 1 WHERE id = conv.id;
      UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = conv.id AND status <> 'invalid';
    END IF;
  END IF;
  RETURN 'recorded';
END;
$function$;


CREATE OR REPLACE FUNCTION public.omni_outbox_finish(p_owner uuid, p_id uuid, p_status text, p_message text DEFAULT NULL::text, p_code text DEFAULT NULL::text, p_delay integer DEFAULT 0)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,attachments,status,occurred_at,updated_at,reply_to_external_id,reply_preview,forwarded,platform_message_id)
      VALUES(o.owner_uid,o.conversation_id,p_message,'outgoing',nullif(o.body,''),public.omni_media_attachment(o.media_id),'sent',now(),now(),o.reply_to_external_id,o.reply_preview,o.forwarded,
      CASE WHEN p_message LIKE 'wamid.%' THEN p_message END)
      ON CONFLICT(conversation_id,external_id) DO UPDATE SET attachments = CASE
        WHEN jsonb_array_length(omni_messages.attachments) = 0 THEN EXCLUDED.attachments ELSE omni_messages.attachments END,
        reply_to_external_id = coalesce(omni_messages.reply_to_external_id,EXCLUDED.reply_to_external_id),
        reply_preview = coalesce(omni_messages.reply_preview,EXCLUDED.reply_preview),
        body = CASE WHEN EXCLUDED.reply_to_external_id IS NOT NULL THEN EXCLUDED.body ELSE omni_messages.body END,
        forwarded = omni_messages.forwarded OR EXCLUDED.forwarded,
        platform_message_id = coalesce(omni_messages.platform_message_id,EXCLUDED.platform_message_id);
    UPDATE omni_conversations SET last_at = greatest(last_at,now()) WHERE id = o.conversation_id;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(o.owner_uid,o.actor_uid,'outbox_'||p_status,o.id::text);
END;
$function$;


CREATE OR REPLACE FUNCTION public.omni_outbox_reconcile(p_owner uuid, p_id uuid, p_message text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o omni_outbox%ROWTYPE;
BEGIN
  IF p_message IS NULL OR length(p_message) NOT BETWEEN 1 AND 200 THEN RETURN false; END IF;
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner AND status = 'uncertain' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE omni_outbox SET status = 'accepted', provider_message_id = p_message, error_code = NULL WHERE id = o.id;
  INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,attachments,status,occurred_at,updated_at,reply_to_external_id,reply_preview,forwarded,platform_message_id)
    VALUES(o.owner_uid,o.conversation_id,p_message,'outgoing',nullif(o.body,''),public.omni_media_attachment(o.media_id),'sent',o.created_at,now(),o.reply_to_external_id,o.reply_preview,o.forwarded,
      CASE WHEN p_message LIKE 'wamid.%' THEN p_message END)
    ON CONFLICT(conversation_id,external_id) DO UPDATE SET attachments = CASE
      WHEN jsonb_array_length(omni_messages.attachments) = 0 THEN EXCLUDED.attachments ELSE omni_messages.attachments END,
        reply_to_external_id = coalesce(omni_messages.reply_to_external_id,EXCLUDED.reply_to_external_id),
        reply_preview = coalesce(omni_messages.reply_preview,EXCLUDED.reply_preview),
        body = CASE WHEN EXCLUDED.reply_to_external_id IS NOT NULL THEN EXCLUDED.body ELSE omni_messages.body END,
        forwarded = omni_messages.forwarded OR EXCLUDED.forwarded,
        platform_message_id = coalesce(omni_messages.platform_message_id,EXCLUDED.platform_message_id);
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(o.owner_uid,o.actor_uid,'outbox_reconciled',o.id::text);
  RETURN true;
END;
$function$;


CREATE OR REPLACE FUNCTION public.omni_outbox_claim(p_owner uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  IF o.forward_group IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid = p_owner AND forward_group = o.forward_group
      AND forward_order < o.forward_order AND status IN ('failed','cancelled')
  ) THEN
    UPDATE omni_outbox SET status = 'failed', error_code = 'forward_previous_failed' WHERE id = o.id;
    RETURN NULL;
  END IF;
  IF o.forward_group IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid = p_owner AND forward_group = o.forward_group
      AND forward_order < o.forward_order AND status <> 'accepted'
  ) THEN RETURN NULL; END IF;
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
  RETURN jsonb_build_object('id',o.id,'body',o.body,'conversationId',c.external_id,'accountId',a.account_id,'key',o.request_key,'mediaId',o.media_id,'replyTo',o.reply_to_platform_id,'replyPreview',o.reply_preview,
    'isReply',o.reply_to_external_id IS NOT NULL,'channel',a.channel);
END;
$function$;


CREATE OR REPLACE FUNCTION public.omni_outbox_due() RETURNS TABLE(owner_uid uuid,id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE omni_outbox SET status = 'uncertain', error_code = 'lease_expired', lease_until = NULL
    WHERE status = 'sending' AND lease_until < now();
  RETURN QUERY SELECT o.owner_uid,o.id FROM omni_outbox o WHERE o.status IN ('pending','retry')
    AND o.available_at <= now()
    AND NOT EXISTS (SELECT 1 FROM omni_outbox b WHERE b.conversation_id = o.conversation_id
      AND b.id <> o.id AND b.status IN ('sending','uncertain'))
    AND NOT EXISTS (SELECT 1 FROM omni_outbox b WHERE b.owner_uid = o.owner_uid AND b.forward_group = o.forward_group
      AND b.forward_order < o.forward_order AND b.status IN ('pending','retry','sending','uncertain'))
    ORDER BY o.available_at,o.created_at,o.forward_order NULLS FIRST LIMIT 5;
END $$;
