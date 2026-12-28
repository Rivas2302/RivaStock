-- Opt-in automatic replies for the omnichannel inbox. Existing businesses remain disabled.
ALTER TABLE public.omni_settings
  ADD COLUMN auto_reply_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN auto_reply_since timestamptz;
ALTER TABLE public.omni_outbox ADD COLUMN auto_suggestion_id uuid;
CREATE UNIQUE INDEX omni_outbox_auto_suggestion_uidx
  ON public.omni_outbox(owner_uid, auto_suggestion_id) WHERE auto_suggestion_id IS NOT NULL;
CREATE INDEX omni_outbox_auto_due_idx ON public.omni_outbox(owner_uid,available_at)
  WHERE auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
CREATE INDEX omni_suggestions_auto_ready_idx ON public.omni_suggestions(owner_uid,created_at DESC)
  WHERE status = 'ready';

CREATE FUNCTION public.omni_auto_settings_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT NEW.suggestions_enabled THEN NEW.auto_reply_enabled := false; END IF;
  IF NOT NEW.auto_reply_enabled THEN NEW.auto_reply_since := NULL;
  ELSIF TG_OP = 'INSERT' THEN NEW.auto_reply_since := now();
  ELSIF NOT OLD.auto_reply_enabled THEN NEW.auto_reply_since := now();
  ELSE NEW.auto_reply_since := OLD.auto_reply_since; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_auto_settings_guard BEFORE INSERT OR UPDATE ON public.omni_settings
  FOR EACH ROW EXECUTE FUNCTION public.omni_auto_settings_guard();

CREATE FUNCTION public.omni_auto_cancel_pending() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.auto_reply_enabled AND NOT NEW.auto_reply_enabled THEN
    UPDATE omni_outbox SET status='cancelled', error_code='auto_disabled'
      WHERE owner_uid=NEW.owner_uid AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_auto_cancel_pending AFTER UPDATE ON public.omni_settings
  FOR EACH ROW EXECUTE FUNCTION public.omni_auto_cancel_pending();

CREATE FUNCTION public.omni_auto_new_conversation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.control='human' AND EXISTS (
    SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND suggestions_enabled AND auto_reply_enabled
  ) THEN NEW.control := 'suggest'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_auto_new_conversation BEFORE INSERT ON public.omni_conversations
  FOR EACH ROW EXECUTE FUNCTION public.omni_auto_new_conversation();

CREATE FUNCTION public.omni_auto_settings(p_enabled boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE own uuid := omni_owner_for('admin');
BEGIN
  IF own IS NULL OR p_enabled IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  INSERT INTO omni_settings(owner_uid,suggestions_enabled,auto_reply_enabled)
    VALUES(own,p_enabled,p_enabled)
    ON CONFLICT(owner_uid) DO UPDATE SET auto_reply_enabled=EXCLUDED.auto_reply_enabled,
      suggestions_enabled=CASE WHEN p_enabled THEN true ELSE omni_settings.suggestions_enabled END;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id)
    VALUES(own,auth.uid(),CASE WHEN p_enabled THEN 'auto_enabled' ELSE 'auto_disabled' END,NULL);
  RETURN jsonb_build_object('ok',true);
END $$;

CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text, p_owner uuid, p_worker uuid, p_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; v_sources jsonb := '[]'; v_products jsonb := '[]';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id = p_worker AND user_id = p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND suggestions_enabled) THEN RETURN NULL; END IF;
  IF p_action = 'claim' THEN
    SELECT s1.* INTO s FROM omni_suggestions s1 JOIN omni_conversations c1 ON c1.id = s1.conversation_id
      WHERE s1.owner_uid = p_owner AND c1.control = 'suggest' AND c1.version = s1.version
        AND s1.available_at <= now() AND (s1.status = 'pending' OR (s1.status = 'processing' AND s1.lease_until < now()))
      ORDER BY s1.available_at FOR UPDATE OF s1 SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE omni_suggestions SET status = 'processing', worker_id = p_worker, lease_until = now() + interval '3 minutes' WHERE id = s.id;
  ELSE
    SELECT * INTO s FROM omni_suggestions WHERE id = p_id AND owner_uid = p_owner
      AND worker_id = p_worker AND status = 'processing' AND lease_until > now() FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  SELECT * INTO c FROM omni_conversations WHERE id = s.conversation_id AND owner_uid = p_owner;
  IF c.control <> 'suggest' OR c.version <> s.version THEN
    UPDATE omni_suggestions SET status = 'invalid', lease_until = NULL, worker_id = NULL WHERE id = s.id;
    RETURN NULL;
  END IF;
  SELECT left(string_agg(body, E'\n' ORDER BY occurred_at, id),1500) INTO q FROM (
    SELECT m.body,m.occurred_at,m.id FROM omni_messages m
    WHERE m.conversation_id = c.id AND m.direction = 'incoming' AND m.status <> 'deleted' AND m.body IS NOT NULL
      AND m.occurred_at > coalesce((SELECT max(o.occurred_at) FROM omni_messages o
        WHERE o.conversation_id = c.id AND o.direction = 'outgoing'), '-infinity'::timestamptz)
      AND m.occurred_at >= (SELECT max(i.occurred_at) - interval '10 minutes' FROM omni_messages i
        WHERE i.conversation_id = c.id AND i.direction = 'incoming')
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 5
  ) recent;
  IF p_action = 'claim' THEN
    IF q IS NULL OR btrim(q) = '' THEN
      IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
        UPDATE omni_suggestions SET status = 'ready', answer = '¡Hola! ¿Podés contarme por escrito qué necesitás?', lease_until = NULL, worker_id = NULL WHERE id = s.id;
      ELSE
        UPDATE omni_suggestions SET status = 'failed', lease_until = NULL, worker_id = NULL WHERE id = s.id;
      END IF;
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('id',s.id,'question',q);
  ELSIF p_action = 'context' THEN
    IF jsonb_typeof(p_payload->'embedding') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_payload->'embedding') <> 384
      OR coalesce(p_payload->>'model','') <> 'Xenova/multilingual-e5-small' THEN RAISE EXCEPTION 'Embedding inválido'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('title',m.title,'section_path',m.section_path,'content',left(m.content,1200))
      ORDER BY m.score DESC),'[]') INTO v_sources FROM (
      SELECT * FROM knowledge_match_chunks(p_owner,(p_payload->'embedding')::text::extensions.vector,q,5,
        '{"catalog_bot":true}'::jsonb,p_payload->>'model') x
      WHERE x.text_rank > 0 OR coalesce(x.similarity,0) >= 0.35 ORDER BY x.score DESC LIMIT 3
    ) m;
    SELECT coalesce(jsonb_agg(v.data),'[]') INTO v_products FROM (
      SELECT jsonb_build_object('name',left(p.name,140),'category',left(coalesce(p.category,''),100),
        'description',left(coalesce(p.description,''),600), 'availability',CASE WHEN p.stock > 0 THEN 'in_stock' ELSE 'out_of_stock' END,
        'price',CASE WHEN cfg.show_prices THEN greatest(p.sale_price,0) END,
        'imageUrl',CASE WHEN p.image_url ~ '^https://' AND length(p.image_url) <= 1000 THEN p.image_url END) data
      FROM catalog_config cfg JOIN products p ON p.user_id = cfg.user_id
      WHERE cfg.user_id = p_owner AND cfg.enabled AND p.show_in_catalog AND NOT p.catalog_only
        AND (cfg.show_out_of_stock OR p.stock > 0)
        AND EXISTS (SELECT 1 FROM regexp_split_to_table(lower(public.kb_unaccent(p.name)), '[^[:alnum:]]+') term
          WHERE length(term) >= 4 AND position(term in lower(public.kb_unaccent(q))) > 0)
      ORDER BY
        CASE WHEN cfg.show_prices AND q ~* '(barat[oa]s?|econ[oó]mic[oa]s?|menor precio|menos caro|menos cara)' THEN
          CASE WHEN p.stock > 0 THEN 0 ELSE 1 END END ASC NULLS LAST,
        CASE WHEN cfg.show_prices AND q ~* '(barat[oa]s?|econ[oó]mic[oa]s?|menor precio|menos caro|menos cara)'
          THEN p.sale_price END ASC NULLS LAST,
        p.name LIMIT 5
    ) v;
    UPDATE omni_suggestions SET sources = jsonb_build_object('documents',v_sources,'products',v_products)::jsonb,
      lease_until = now() + interval '3 minutes' WHERE id = s.id;
    RETURN jsonb_build_object('sources',v_sources,'products',v_products);
  ELSIF p_action IN ('complete','fail') THEN
    IF p_action = 'complete' AND length(btrim(coalesce(p_payload->>'answer',''))) BETWEEN 2 AND 1000
      AND jsonb_typeof(s.sources) = 'object'
      AND (jsonb_array_length(s.sources->'documents') > 0 OR jsonb_array_length(s.sources->'products') > 0) THEN
      UPDATE omni_suggestions SET status = 'ready', answer = btrim(p_payload->>'answer'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
    ELSIF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
      UPDATE omni_suggestions SET status = 'ready',
        answer = CASE WHEN lower(btrim(coalesce(q,''))) ~ '^[¡¿ ]*(hola|buenas|buen dia|buen día|buenos dias|buenos días|buenas tardes|buenas noches)[!?.¡¿ ]*$'
          THEN '¡Hola! ¿En qué te puedo ayudar?'
          ELSE '¡Gracias por escribirnos! ¿Me compartís algún detalle más sobre lo que necesitás? Así podemos ayudarte mejor.' END,
        lease_until = NULL, worker_id = NULL WHERE id = s.id;
    ELSE
      UPDATE omni_suggestions SET status = 'failed', answer = NULL, lease_until = NULL, worker_id = NULL WHERE id = s.id;
    END IF;
    RETURN jsonb_build_object('ok',true);
  END IF;
  RAISE EXCEPTION 'Acción inválida';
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
  IF o.auto_suggestion_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM omni_suggestions s JOIN omni_settings cfg ON cfg.owner_uid = s.owner_uid
    WHERE s.id = o.auto_suggestion_id AND s.owner_uid = p_owner AND s.conversation_id = c.id
      AND s.version = c.version AND s.status = 'ready' AND cfg.auto_reply_enabled AND cfg.suggestions_enabled
      AND c.control = 'suggest' AND s.created_at >= cfg.auto_reply_since
  ) THEN
    UPDATE omni_outbox SET status = 'cancelled', error_code = 'auto_control_changed' WHERE id = o.id;
    RETURN NULL;
  END IF;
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
    -- A provider echo of an accepted AI reply must not take the conversation away from AI.
    IF (typ = 'message.sent' OR p_event->>'direction' = 'outgoing') AND EXISTS (
      SELECT 1 FROM omni_outbox o WHERE o.owner_uid = c.owner_uid AND o.conversation_id = conv.id
        AND o.auto_suggestion_id IS NOT NULL AND o.status = 'accepted'
        AND o.provider_message_id IN (mid, p_event->>'platformMessageId')
    ) THEN
      UPDATE omni_conversations SET last_at = greatest(last_at,at_time) WHERE id = conv.id;
      RETURN 'recorded';
    END IF;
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

CREATE FUNCTION public.omni_auto_prepare(p_owner uuid) RETURNS TABLE(outbox_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE candidate record; s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND auto_reply_enabled AND suggestions_enabled
    AND auto_reply_since IS NOT NULL) THEN RETURN; END IF;
  -- Lock the conversation before queueing. This matches the operator and webhook lock order.
  FOR candidate IN
    SELECT x.id AS suggestion_id, cv.id AS conversation_id
    FROM omni_suggestions x JOIN omni_conversations cv ON cv.id=x.conversation_id AND cv.owner_uid=x.owner_uid
      JOIN omni_settings cfg ON cfg.owner_uid=x.owner_uid
    WHERE x.owner_uid=p_owner AND x.status='ready' AND x.answer IS NOT NULL
      AND length(btrim(x.answer)) BETWEEN 2 AND 1000
      AND x.created_at >= greatest(cfg.auto_reply_since,now()-interval '10 minutes')
      AND cv.control='suggest' AND cv.version=x.version
      AND NOT EXISTS (SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.request_key=x.id)
    ORDER BY x.created_at DESC LIMIT 10 FOR UPDATE OF cv SKIP LOCKED
  LOOP
    SELECT * INTO c FROM omni_conversations WHERE id=candidate.conversation_id AND owner_uid=p_owner;
    SELECT * INTO s FROM omni_suggestions WHERE id=candidate.suggestion_id AND owner_uid=p_owner;
    IF c.control='suggest' AND c.version=s.version AND s.status='ready'
      AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND auto_reply_enabled AND suggestions_enabled
        AND s.created_at >= auto_reply_since)
      AND EXISTS (SELECT 1 FROM omni_messages WHERE conversation_id=c.id AND direction='incoming'
        AND status <> 'deleted' AND occurred_at > now()-interval '24 hours')
    THEN
      INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id)
        VALUES(p_owner,c.id,s.id,btrim(s.answer),s.id) ON CONFLICT(owner_uid,request_key) DO NOTHING;
    END IF;
  END LOOP;
  RETURN QUERY SELECT o.id FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.auto_suggestion_id IS NOT NULL
    AND o.status IN ('pending','retry') AND o.available_at <= now()
    ORDER BY o.available_at,o.created_at LIMIT 5;
END $$;

REVOKE ALL ON FUNCTION public.omni_auto_settings(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.omni_auto_settings(boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.omni_auto_prepare(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_auto_prepare(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.omni_auto_settings_guard(), public.omni_auto_cancel_pending(),
  public.omni_auto_new_conversation() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.omni_suggestion_worker(text,uuid,uuid,uuid,jsonb),
  public.omni_outbox_claim(uuid,uuid), public.omni_ingest(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_worker(text,uuid,uuid,uuid,jsonb),
  public.omni_outbox_claim(uuid,uuid), public.omni_ingest(jsonb) TO service_role;
