-- Additive, provider-independent inbox. Apply in isolated staging first.
BEGIN;

CREATE FUNCTION public.omni_owner_for(p_action text)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_action NOT IN ('read','write','admin') THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM collaborators WHERE user_uid = v_uid AND revoked_at IS NULL) THEN
    RETURN v_uid;
  END IF;
  IF p_action <> 'admin' AND has_permission(v_uid, 'pedidos', p_action) THEN
    RETURN get_owner_uid(v_uid);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TABLE public.omni_profiles (
  owner_uid uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'zernio' CHECK (provider = 'zernio'),
  profile_id text NOT NULL UNIQUE CHECK (length(profile_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_uid, profile_id)
);
CREATE TABLE public.omni_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  profile_id text NOT NULL,
  account_id text NOT NULL UNIQUE CHECK (length(account_id) BETWEEN 1 AND 200),
  channel text NOT NULL CHECK (channel IN ('whatsapp','instagram','facebook')),
  label text NOT NULL DEFAULT '' CHECK (length(label) <= 160),
  status text NOT NULL CHECK (status IN ('connected','disconnected','reconnect')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_uid, profile_id) REFERENCES public.omni_profiles(owner_uid, profile_id) ON DELETE CASCADE,
  UNIQUE(owner_uid, id)
);
CREATE TABLE public.omni_connection_attempts (
  id text PRIMARY KEY,
  owner_uid uuid NOT NULL REFERENCES public.omni_profiles(owner_uid) ON DELETE CASCADE,
  actor_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('whatsapp','instagram','facebook')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '3 hours',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.omni_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL,
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 200),
  contact_name text NOT NULL DEFAULT '' CHECK (length(contact_name) <= 160),
  control text NOT NULL DEFAULT 'human' CHECK (control IN ('human','suggest')),
  assigned_uid uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  version bigint NOT NULL DEFAULT 0,
  unread integer NOT NULL DEFAULT 0 CHECK (unread >= 0),
  last_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_uid, connection_id) REFERENCES public.omni_connections(owner_uid, id) ON DELETE CASCADE,
  UNIQUE(owner_uid, connection_id, external_id), UNIQUE(owner_uid, id)
);
CREATE INDEX omni_conversations_list_idx ON public.omni_conversations(owner_uid, last_at DESC, id);
CREATE TABLE public.omni_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 200),
  direction text NOT NULL CHECK (direction IN ('incoming','outgoing')),
  body text CHECK (body IS NULL OR length(body) <= 8000),
  attachments jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attachments) = 'array' AND jsonb_array_length(attachments) <= 20),
  status text NOT NULL CHECK (status IN ('received','sent','delivered','read','failed','deleted')),
  occurred_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  edited_at timestamptz,
  FOREIGN KEY (owner_uid, conversation_id) REFERENCES public.omni_conversations(owner_uid, id) ON DELETE CASCADE,
  UNIQUE(conversation_id, external_id)
);
CREATE INDEX omni_messages_page_idx ON public.omni_messages(conversation_id, occurred_at DESC, id DESC);
CREATE TABLE public.omni_events (
  event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 200),
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL,
  event_type text NOT NULL,
  message_id text,
  pending_edit text CHECK (pending_edit IS NULL OR length(pending_edit) <= 8000),
  conversation_external_id text,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_uid, connection_id) REFERENCES public.omni_connections(owner_uid, id) ON DELETE CASCADE
);
CREATE TABLE public.omni_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  actor_uid uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_uid, conversation_id) REFERENCES public.omni_conversations(owner_uid, id) ON DELETE CASCADE
);
CREATE TABLE public.omni_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  version bigint NOT NULL,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','invalid','failed')),
  available_at timestamptz NOT NULL DEFAULT now() + interval '3 seconds',
  lease_until timestamptz,
  worker_id uuid,
  answer text CHECK (answer IS NULL OR length(answer) <= 1000),
  sources jsonb NOT NULL DEFAULT '{"documents":[],"products":[]}' CHECK (jsonb_typeof(sources) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_uid, conversation_id) REFERENCES public.omni_conversations(owner_uid, id) ON DELETE CASCADE,
  UNIQUE(conversation_id, version)
);
CREATE INDEX omni_suggestions_queue_idx ON public.omni_suggestions(owner_uid, available_at) WHERE status IN ('pending','processing');
CREATE TABLE public.omni_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  actor_uid uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  request_key uuid NOT NULL,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','accepted','uncertain','failed','retry','cancelled')),
  provider_message_id text,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_uid, conversation_id) REFERENCES public.omni_conversations(owner_uid, id) ON DELETE CASCADE,
  UNIQUE(owner_uid, request_key)
);
CREATE INDEX omni_outbox_queue_idx ON public.omni_outbox(owner_uid, available_at) WHERE status IN ('pending','retry','sending');
CREATE TABLE public.omni_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_uid uuid,
  action text NOT NULL,
  subject_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.omni_settings (
  owner_uid uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  suggestions_enabled boolean NOT NULL DEFAULT false,
  retention_enabled boolean NOT NULL DEFAULT false,
  retention_days integer NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 7 AND 3650),
  last_cleanup_at timestamptz
);

-- No direct client writes. Connection attempts, event ledger and audit are service-only.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['omni_profiles','omni_connections','omni_connection_attempts','omni_conversations',
    'omni_messages','omni_events','omni_notes','omni_suggestions','omni_outbox','omni_audit','omni_settings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['omni_connections','omni_conversations','omni_messages','omni_notes','omni_suggestions','omni_outbox','omni_settings'] LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('CREATE POLICY omni_read ON public.%I FOR SELECT TO authenticated USING (owner_uid = (SELECT public.omni_owner_for(''read'')))', t);
  END LOOP;
END;
$$;

CREATE FUNCTION public.omni_ingest(p_event jsonb)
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

CREATE FUNCTION public.omni_operator(p_action text, p_conversation uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
      UPDATE omni_conversations SET control = p_payload->>'control', version = version + 1 WHERE id = conv.id;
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
      UPDATE omni_conversations SET assigned_uid = (p_payload->>'actor')::uuid WHERE id = conv.id;
    ELSIF p_action = 'send' THEN
      body_text := btrim(p_payload->>'body'); key_id := (p_payload->>'request_key')::uuid;
      IF key_id IS NULL OR body_text IS NULL OR length(body_text) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Mensaje inválido'; END IF;
      SELECT * INTO outrow FROM omni_outbox WHERE owner_uid = own AND request_key = key_id;
      IF FOUND THEN
        IF outrow.conversation_id <> conv.id OR outrow.body <> body_text THEN RAISE EXCEPTION 'Clave reutilizada'; END IF;
        RETURN jsonb_build_object('outbox_id',outrow.id,'status',outrow.status);
      END IF;
      UPDATE omni_conversations SET control = 'human', version = version + 1 WHERE id = conv.id;
      UPDATE omni_suggestions SET status = 'invalid' WHERE conversation_id = conv.id AND status <> 'invalid';
      INSERT INTO omni_outbox(owner_uid,conversation_id,actor_uid,request_key,body)
        VALUES(own,conv.id,actor,key_id,body_text) RETURNING * INTO outrow;
      result := jsonb_build_object('outbox_id',outrow.id,'status',outrow.status);
    ELSE RAISE EXCEPTION 'Acción inválida'; END IF;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,p_action,p_conversation::text);
  RETURN result;
END;
$$;

CREATE FUNCTION public.omni_operators()
RETURNS TABLE(uid uuid, label text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT owner_uid, 'Propietario'::text FROM (SELECT omni_owner_for('read') owner_uid) x WHERE owner_uid IS NOT NULL
  UNION ALL
  SELECT c.user_uid, coalesce(nullif(u.email,''),'Colaborador')::text FROM collaborators c
    JOIN auth.users u ON u.id = c.user_uid
    WHERE c.owner_uid = omni_owner_for('read') AND c.revoked_at IS NULL;
$$;

CREATE FUNCTION public.omni_conversation_list(p_channel text DEFAULT NULL, p_control text DEFAULT NULL,
  p_query text DEFAULT '', p_offset integer DEFAULT 0)
RETURNS TABLE(id uuid, contact_name text, channel text, control text, assigned_uid uuid, version bigint,
  unread integer, last_at timestamptz, last_message text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT c.id,c.contact_name,a.channel,c.control,c.assigned_uid,c.version,c.unread,c.last_at,
    (SELECT left(m.body,180) FROM omni_messages m WHERE m.conversation_id = c.id ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1)
  FROM omni_conversations c JOIN omni_connections a ON a.id = c.connection_id
  WHERE c.owner_uid = omni_owner_for('read') AND (p_channel IS NULL OR a.channel = p_channel)
    AND (p_control IS NULL OR (p_control = 'unread' AND c.unread > 0) OR c.control = p_control)
    AND (coalesce(p_query,'') = '' OR position(lower(left(p_query,100)) in lower(c.contact_name)) > 0
      OR EXISTS (SELECT 1 FROM omni_messages m WHERE m.conversation_id = c.id
        AND position(lower(left(p_query,100)) in lower(coalesce(m.body,''))) > 0))
  ORDER BY c.last_at DESC,c.id DESC LIMIT 51 OFFSET greatest(coalesce(p_offset,0),0);
$$;

-- Claims are serialized per conversation. An ambiguous send is never retried automatically.
CREATE FUNCTION public.omni_outbox_claim(p_owner uuid, p_id uuid)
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
  UPDATE omni_outbox SET status = 'sending', attempts = attempts + 1, lease_until = now() + interval '30 seconds'
    WHERE id = o.id;
  RETURN jsonb_build_object('id',o.id,'body',o.body,'conversationId',c.external_id,'accountId',a.account_id,'key',o.request_key);
END;
$$;

CREATE FUNCTION public.omni_outbox_finish(p_owner uuid, p_id uuid, p_status text, p_message text DEFAULT NULL,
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
    INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,status,occurred_at,updated_at)
      VALUES(o.owner_uid,o.conversation_id,p_message,'outgoing',o.body,'sent',now(),now())
      ON CONFLICT(conversation_id,external_id) DO NOTHING;
    UPDATE omni_conversations SET last_at = greatest(last_at,now()) WHERE id = o.conversation_id;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(o.owner_uid,o.actor_uid,'outbox_'||p_status,o.id::text);
END;
$$;

CREATE FUNCTION public.omni_outbox_due()
RETURNS TABLE(owner_uid uuid,id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE omni_outbox SET status = 'uncertain', error_code = 'lease_expired', lease_until = NULL
    WHERE status = 'sending' AND lease_until < now();
  RETURN QUERY SELECT o.owner_uid,o.id FROM omni_outbox o WHERE o.status IN ('pending','retry')
    AND o.available_at <= now()
    AND NOT EXISTS (SELECT 1 FROM omni_outbox b WHERE b.conversation_id = o.conversation_id
      AND b.id <> o.id AND b.status IN ('sending','uncertain'))
    ORDER BY o.available_at LIMIT 5;
END;
$$;

CREATE FUNCTION public.omni_outbox_reconcile(p_owner uuid, p_id uuid, p_message text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o omni_outbox%ROWTYPE;
BEGIN
  IF p_message IS NULL OR length(p_message) NOT BETWEEN 1 AND 200 THEN RETURN false; END IF;
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner AND status = 'uncertain' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE omni_outbox SET status = 'accepted', provider_message_id = p_message, error_code = NULL WHERE id = o.id;
  INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,status,occurred_at,updated_at)
    VALUES(o.owner_uid,o.conversation_id,p_message,'outgoing',o.body,'sent',o.created_at,now())
    ON CONFLICT(conversation_id,external_id) DO NOTHING;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(o.owner_uid,o.actor_uid,'outbox_reconciled',o.id::text);
  RETURN true;
END;
$$;

-- The paired Bridge only receives bounded, public-safe context. It has no sending capability.
CREATE FUNCTION public.omni_suggestion_worker(p_action text, p_owner uuid, p_worker uuid,
  p_id uuid DEFAULT NULL, p_payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $$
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
    SELECT body,occurred_at,id FROM omni_messages WHERE conversation_id = c.id AND direction = 'incoming'
      AND status <> 'deleted' AND body IS NOT NULL ORDER BY occurred_at DESC,id DESC LIMIT 5
  ) recent;
  IF p_action = 'claim' THEN
    IF q IS NULL OR btrim(q) = '' THEN
      UPDATE omni_suggestions SET status = 'failed', lease_until = NULL, worker_id = NULL WHERE id = s.id;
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
      ORDER BY p.name LIMIT 5
    ) v;
    UPDATE omni_suggestions SET sources = jsonb_build_object('documents',v_sources,'products',v_products)::jsonb,
      lease_until = now() + interval '3 minutes' WHERE id = s.id;
    RETURN jsonb_build_object('sources',v_sources,'products',v_products);
  ELSIF p_action IN ('complete','fail') THEN
    IF p_action = 'complete' AND length(btrim(coalesce(p_payload->>'answer',''))) BETWEEN 2 AND 1000
      AND jsonb_typeof(s.sources) = 'object'
      AND (jsonb_array_length(s.sources->'documents') > 0 OR jsonb_array_length(s.sources->'products') > 0) THEN
      UPDATE omni_suggestions SET status = 'ready', answer = btrim(p_payload->>'answer'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
    ELSE
      UPDATE omni_suggestions SET status = 'failed', answer = NULL, lease_until = NULL, worker_id = NULL WHERE id = s.id;
    END IF;
    RETURN jsonb_build_object('ok',true);
  END IF;
  RAISE EXCEPTION 'Acción inválida';
END;
$$;

REVOKE ALL ON FUNCTION public.omni_owner_for(text), public.omni_ingest(jsonb),
  public.omni_operator(text,uuid,jsonb), public.omni_operators(), public.omni_conversation_list(text,text,text,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_owner_for(text), public.omni_operator(text,uuid,jsonb), public.omni_operators(),
  public.omni_conversation_list(text,text,text,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.omni_ingest(jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.omni_outbox_claim(uuid,uuid), public.omni_outbox_finish(uuid,uuid,text,text,text,integer),
  public.omni_suggestion_worker(text,uuid,uuid,uuid,jsonb), public.omni_outbox_due(),
  public.omni_outbox_reconcile(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_outbox_claim(uuid,uuid), public.omni_outbox_finish(uuid,uuid,text,text,text,integer),
  public.omni_suggestion_worker(text,uuid,uuid,uuid,jsonb), public.omni_outbox_due(),
  public.omni_outbox_reconcile(uuid,uuid,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
