-- Store provider-supplied WhatsApp numbers separately from display names.
ALTER TABLE public.omni_conversations ADD COLUMN contact_phone text
  CHECK (contact_phone IS NULL OR contact_phone ~ '^\+[1-9][0-9]{7,14}$');

CREATE OR REPLACE FUNCTION public.omni_ingest(p_event jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
    INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,attachments,status,occurred_at,updated_at)
      VALUES(c.owner_uid,conv.id,mid,
        CASE WHEN typ = 'message.received' THEN COALESCE(p_event->>'direction','incoming') ELSE 'outgoing' END,
        p_event->>'text',COALESCE(p_event->'attachments','[]'),msg_status,at_time,at_time)
      ON CONFLICT(conversation_id,external_id) DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    IF inserted = 0 THEN RETURN 'recorded'; END IF;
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
$$;

DROP FUNCTION public.omni_conversation_list(text,text,text,integer);
CREATE FUNCTION public.omni_conversation_list(p_channel text DEFAULT NULL, p_control text DEFAULT NULL,
  p_query text DEFAULT '', p_offset integer DEFAULT 0)
RETURNS TABLE(id uuid, contact_name text, channel text, control text, assigned_uid uuid, version bigint,
  unread integer, last_at timestamptz, last_message text, contact_phone text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT c.id,c.contact_name,a.channel,c.control,c.assigned_uid,c.version,c.unread,c.last_at,
    (SELECT left(m.body,180) FROM omni_messages m WHERE m.conversation_id = c.id ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1), c.contact_phone
  FROM omni_conversations c JOIN omni_connections a ON a.id = c.connection_id
  WHERE c.owner_uid = omni_owner_for('read') AND (p_channel IS NULL OR a.channel = p_channel)
    AND (p_control IS NULL OR (p_control = 'unread' AND c.unread > 0) OR c.control = p_control)
    AND (coalesce(p_query,'') = '' OR position(lower(left(p_query,100)) in lower(c.contact_name)) > 0
      OR position(lower(left(p_query,100)) in lower(coalesce(c.contact_phone,''))) > 0
      OR EXISTS (SELECT 1 FROM omni_messages m WHERE m.conversation_id = c.id
        AND position(lower(left(p_query,100)) in lower(coalesce(m.body,''))) > 0))
  ORDER BY c.last_at DESC,c.id DESC LIMIT 51 OFFSET greatest(coalesce(p_offset,0),0);
$$;
REVOKE ALL ON FUNCTION public.omni_conversation_list(text,text,text,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.omni_conversation_list(text,text,text,integer) TO authenticated, service_role;

-- Service-only, bounded identity refresh for a verified business connection.
CREATE FUNCTION public.omni_update_contact_identities(p_owner uuid, p_connection uuid, p_contacts jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_contacts) IS DISTINCT FROM 'array' OR jsonb_array_length(p_contacts) > 100 THEN
    RAISE EXCEPTION 'Invalid contacts';
  END IF;
  UPDATE omni_conversations c SET
    contact_name = coalesce(nullif(left(btrim(x.item->>'senderName'),160),''),c.contact_name),
    contact_phone = CASE WHEN x.item->>'contactPhone' ~ '^\+[1-9][0-9]{7,14}$'
      THEN x.item->>'contactPhone' ELSE c.contact_phone END
  FROM jsonb_array_elements(p_contacts) AS x(item)
  WHERE c.owner_uid = p_owner AND c.connection_id = p_connection AND c.external_id = x.item->>'id'
    AND EXISTS (SELECT 1 FROM omni_connections a WHERE a.id = p_connection
      AND a.owner_uid = p_owner AND a.channel = 'whatsapp' AND a.status = 'connected');
END;
$$;
REVOKE ALL ON FUNCTION public.omni_update_contact_identities(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_update_contact_identities(uuid,uuid,jsonb) TO service_role;
