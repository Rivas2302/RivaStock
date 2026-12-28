-- Global automatic handling with persistent human takeover.
ALTER TABLE public.omni_settings ADD COLUMN auto_scope_all boolean NOT NULL DEFAULT false;
ALTER TABLE public.omni_conversations
  ADD COLUMN auto_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN auto_scope_managed boolean NOT NULL DEFAULT false;

-- Preserve existing explicit human handling when global mode is enabled.
UPDATE public.omni_conversations c SET auto_paused=true
WHERE c.control='human' AND (c.assigned_uid IS NOT NULL
  OR EXISTS (SELECT 1 FROM public.omni_audit a WHERE a.owner_uid=c.owner_uid
    AND a.subject_id=c.id::text AND a.action='control')
  OR EXISTS (SELECT 1 FROM public.omni_messages m WHERE m.conversation_id=c.id
    AND m.direction='outgoing' AND m.occurred_at>now()-interval '30 minutes'));

CREATE OR REPLACE FUNCTION public.omni_auto_settings_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT NEW.suggestions_enabled THEN NEW.auto_reply_enabled := false; END IF;
  IF NOT NEW.auto_reply_enabled THEN NEW.auto_reply_since := NULL;
  ELSIF TG_OP = 'INSERT' THEN NEW.auto_reply_since := now();
  ELSIF NOT OLD.auto_reply_enabled THEN NEW.auto_reply_since := now();
  ELSE NEW.auto_reply_since := OLD.auto_reply_since; END IF;
  IF NOT NEW.auto_reply_enabled THEN NEW.auto_scope_all := false; END IF;
  RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.omni_auto_new_conversation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.control='human' AND EXISTS (
    SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND suggestions_enabled AND auto_reply_enabled
  ) THEN
    NEW.control := 'suggest';
    NEW.auto_scope_managed := EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND auto_scope_all);
  END IF;
  RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.omni_operator(p_action text, p_conversation uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  own uuid := omni_owner_for('write');
  actor uuid := auth.uid();
  conv omni_conversations%ROWTYPE;
  result jsonb := '{}';
  outrow omni_outbox%ROWTYPE;
  body_text text;
  key_id uuid;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action = 'retention' THEN
    IF omni_owner_for('admin') IS NULL OR jsonb_typeof(p_payload->'enabled') IS DISTINCT FROM 'boolean'
      OR coalesce((p_payload->>'days')::integer,0) NOT BETWEEN 7 AND 3650 THEN RAISE EXCEPTION 'Configuración inválida'; END IF;
    INSERT INTO omni_settings(owner_uid,retention_enabled,retention_days) VALUES(own,(p_payload->>'enabled')::boolean,(p_payload->>'days')::integer)
      ON CONFLICT(owner_uid) DO UPDATE SET retention_enabled = EXCLUDED.retention_enabled, retention_days = EXCLUDED.retention_days;
    result := jsonb_build_object('ok',true);
  ELSIF p_action = 'settings' THEN
    IF omni_owner_for('admin') IS NULL OR jsonb_typeof(p_payload->'enabled') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Sin permiso'; END IF;
    INSERT INTO omni_settings(owner_uid,suggestions_enabled) VALUES(own,(p_payload->>'enabled')::boolean)
      ON CONFLICT(owner_uid) DO UPDATE SET suggestions_enabled = EXCLUDED.suggestions_enabled;
    IF NOT (p_payload->>'enabled')::boolean THEN
      UPDATE omni_conversations SET control = 'human', version = version + 1 WHERE owner_uid = own AND control = 'suggest';
      UPDATE omni_suggestions SET status = 'invalid' WHERE owner_uid = own AND status <> 'invalid';
    END IF;
    result := jsonb_build_object('ok',true);
  ELSE
    SELECT * INTO conv FROM omni_conversations WHERE id = p_conversation AND owner_uid = own FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Conversación inexistente'; END IF;
    IF p_action = 'control' THEN
      IF p_payload->>'control' NOT IN ('human','suggest') OR p_payload->>'control' IS NULL THEN RAISE EXCEPTION 'Control inválido'; END IF;
      IF p_payload->>'control' = 'suggest' AND NOT EXISTS (
        SELECT 1 FROM omni_settings WHERE owner_uid = own AND suggestions_enabled
      ) THEN RAISE EXCEPTION 'Habilitá las sugerencias en Canales'; END IF;
      UPDATE omni_conversations SET control = p_payload->>'control', version = version + 1,
        auto_paused = (p_payload->>'control' = 'human'), auto_scope_managed = false,
        assigned_uid = CASE WHEN p_payload->>'control' = 'human' THEN actor ELSE NULL END WHERE id = conv.id;
      UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = conv.id AND status <> 'invalid';
      UPDATE omni_outbox SET status = 'cancelled' WHERE conversation_id = conv.id AND status IN ('pending','retry');
    ELSIF p_action = 'read' THEN
      UPDATE omni_conversations SET unread = 0 WHERE id = conv.id;
    ELSIF p_action = 'note' THEN
      INSERT INTO omni_notes(owner_uid,conversation_id,actor_uid,body)
        VALUES(own,conv.id,actor,btrim(p_payload->>'body'));
    ELSIF p_action = 'assign' THEN
      IF p_payload->>'actor' IS NOT NULL AND (p_payload->>'actor')::uuid <> own
        AND NOT EXISTS (SELECT 1 FROM collaborators WHERE owner_uid = own AND user_uid = (p_payload->>'actor')::uuid AND revoked_at IS NULL)
        THEN RAISE EXCEPTION 'Operador inválido'; END IF;
      IF p_payload->>'actor' IS NOT NULL THEN
        UPDATE omni_conversations SET assigned_uid = (p_payload->>'actor')::uuid, control='human',
          auto_paused=true, auto_scope_managed=false, version=version+1 WHERE id=conv.id;
        UPDATE omni_suggestions SET status='invalid' WHERE conversation_id=conv.id AND status<>'invalid';
        UPDATE omni_outbox SET status='cancelled' WHERE conversation_id=conv.id AND status IN ('pending','retry');
      ELSE
        UPDATE omni_conversations SET assigned_uid=NULL WHERE id=conv.id;
      END IF;
    ELSIF p_action = 'send' THEN
      body_text := btrim(p_payload->>'body'); key_id := (p_payload->>'request_key')::uuid;
      IF key_id IS NULL OR body_text IS NULL OR length(body_text) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Mensaje inválido'; END IF;
      SELECT * INTO outrow FROM omni_outbox WHERE owner_uid = own AND request_key = key_id;
      IF FOUND THEN
        IF outrow.conversation_id <> conv.id OR outrow.body <> body_text THEN RAISE EXCEPTION 'Clave reutilizada'; END IF;
        RETURN jsonb_build_object('outbox_id',outrow.id,'status',outrow.status);
      END IF;
      UPDATE omni_conversations SET control = 'human', version = version + 1,
        auto_paused=true, auto_scope_managed=false, assigned_uid=actor WHERE id=conv.id;
      UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = conv.id AND status <> 'invalid';
      INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body)
        VALUES(own,conv.id,actor,key_id,body_text) RETURNING * INTO outrow;
      result := jsonb_build_object('outbox_id',outrow.id,'status',outrow.status);
    ELSE RAISE EXCEPTION 'Acción inválida'; END IF;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,p_action,p_conversation::text);
  RETURN result;
END;
$function$
;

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
    UPDATE omni_conversations SET control = 'human', version = version + 1, auto_paused=true, auto_scope_managed=false WHERE id = conv.id;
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
    -- A provider echo of an accepted AI reply must not take the conversation away from AI.
    IF (typ = 'message.sent' OR p_event->>'direction' = 'outgoing') AND EXISTS (
      SELECT 1 FROM omni_outbox o WHERE o.owner_uid = c.owner_uid AND o.conversation_id = conv.id
        AND o.auto_suggestion_id IS NOT NULL AND o.status = 'accepted'
        AND o.provider_message_id IN (mid, p_event->>'platformMessageId')
    ) THEN
      UPDATE omni_conversations SET last_at = greatest(last_at,at_time) WHERE id = conv.id;
      RETURN 'recorded';
    END IF;
    -- Existing conversations join the global scope on their next inbound message.
    IF is_inbound AND conv.control='human' AND NOT conv.auto_paused AND EXISTS (
      SELECT 1 FROM omni_settings WHERE owner_uid=c.owner_uid AND auto_reply_enabled AND auto_scope_all AND suggestions_enabled
    ) THEN
      UPDATE omni_conversations SET control='suggest',auto_scope_managed=true WHERE id=conv.id;
    END IF;
    UPDATE omni_conversations SET last_at = greatest(last_at,at_time), version = version + 1,
      auto_paused = CASE WHEN typ = 'message.sent' OR p_event->>'direction' = 'outgoing'
        OR COALESCE((p_event->>'standby')::boolean,false) THEN true ELSE auto_paused END,
      auto_scope_managed = CASE WHEN typ = 'message.sent' OR p_event->>'direction' = 'outgoing'
        OR COALESCE((p_event->>'standby')::boolean,false) THEN false ELSE auto_scope_managed END,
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
$function$
;


CREATE FUNCTION public.omni_auto_scope_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.auto_scope_all AND (TG_OP='INSERT' OR NOT OLD.auto_scope_all) THEN
    UPDATE omni_conversations SET control='suggest',auto_scope_managed=true,version=version+1
      WHERE owner_uid=NEW.owner_uid AND control='human' AND NOT auto_paused;
  ELSIF TG_OP='UPDATE' AND OLD.auto_scope_all AND NOT NEW.auto_scope_all THEN
    UPDATE omni_suggestions SET status='invalid' WHERE conversation_id IN (
      SELECT id FROM omni_conversations WHERE owner_uid=NEW.owner_uid AND auto_scope_managed
    ) AND status<>'invalid';
    UPDATE omni_outbox SET status='cancelled',error_code='global_scope_disabled'
      WHERE owner_uid=NEW.owner_uid AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry')
        AND conversation_id IN (SELECT id FROM omni_conversations WHERE owner_uid=NEW.owner_uid AND auto_scope_managed);
    UPDATE omni_conversations SET control='human',auto_scope_managed=false,version=version+1
      WHERE owner_uid=NEW.owner_uid AND auto_scope_managed;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_auto_scope_sync AFTER INSERT OR UPDATE ON public.omni_settings
  FOR EACH ROW EXECUTE FUNCTION public.omni_auto_scope_sync();

CREATE FUNCTION public.omni_auto_scope_settings(p_enabled boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid := omni_owner_for('admin');
BEGIN
  IF own IS NULL OR p_enabled IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  INSERT INTO omni_settings(owner_uid,suggestions_enabled,auto_reply_enabled,auto_scope_all)
    VALUES(own,p_enabled,p_enabled,p_enabled)
    ON CONFLICT(owner_uid) DO UPDATE SET auto_scope_all=EXCLUDED.auto_scope_all,
      auto_reply_enabled=CASE WHEN p_enabled THEN true ELSE omni_settings.auto_reply_enabled END,
      suggestions_enabled=CASE WHEN p_enabled THEN true ELSE omni_settings.suggestions_enabled END;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id)
    VALUES(own,auth.uid(),CASE WHEN p_enabled THEN 'auto_global_enabled' ELSE 'auto_global_disabled' END,NULL);
  RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.omni_auto_scope_sync(), public.omni_auto_scope_settings(boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.omni_auto_scope_settings(boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.omni_queue_forward(p_owner uuid, p_actor uuid, p_source uuid, p_destination uuid, p_key uuid, p_media uuid[])
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  UPDATE omni_conversations SET control = 'human', version = version + 1, auto_paused=true, auto_scope_managed=false, assigned_uid=p_actor WHERE id = p_destination;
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
END $function$
;

CREATE OR REPLACE FUNCTION public.omni_queue_media(p_conversation uuid, p_media uuid, p_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  UPDATE omni_conversations SET control = 'human', version = version + 1, auto_paused=true, auto_scope_managed=false, assigned_uid=actor WHERE id = p_conversation;
  UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = p_conversation AND status <> 'invalid';
  INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body,media_id)
    VALUES(own,p_conversation,actor,p_key,'',p_media) RETURNING * INTO o;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,'send_media',p_conversation::text);
  RETURN jsonb_build_object('outbox_id',o.id,'status',o.status);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.omni_queue_reply(p_conversation uuid, p_target uuid, p_body text, p_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  UPDATE omni_conversations SET control = 'human', version = version + 1, auto_paused=true, auto_scope_managed=false, assigned_uid=actor WHERE id = p_conversation;
  UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = p_conversation AND status <> 'invalid';
  INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body,reply_to_external_id,reply_to_platform_id,reply_preview)
   VALUES(own,p_conversation,actor,p_key,msg,target.external_id,coalesce(target.platform_message_id,
     CASE WHEN target.external_id LIKE 'wamid.%' THEN target.external_id END),omni_message_preview(target)) RETURNING * INTO o;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,'send_reply',p_conversation::text);
  RETURN jsonb_build_object('outbox_id',o.id,'status',o.status);
END $function$
;
