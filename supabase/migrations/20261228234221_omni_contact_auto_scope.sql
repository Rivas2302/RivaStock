-- Automatic replies require an explicit per-conversation opt-in.
ALTER TABLE public.omni_conversations ADD COLUMN auto_reply_allowed boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.omni_auto_new_conversation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  -- New conversations never inherit automatic handling.
  NEW.auto_reply_allowed := false;
  NEW.auto_scope_managed := false;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.omni_auto_scope_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.omni_auto_settings_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  NEW.auto_scope_all := false;
  IF NOT NEW.suggestions_enabled THEN NEW.auto_reply_enabled := false; END IF;
  IF NOT NEW.auto_reply_enabled THEN NEW.auto_reply_since := NULL;
  ELSIF TG_OP = 'INSERT' THEN NEW.auto_reply_since := now();
  ELSIF NOT OLD.auto_reply_enabled THEN NEW.auto_reply_since := now();
  ELSE NEW.auto_reply_since := OLD.auto_reply_since; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.omni_auto_scope_settings(p_enabled boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF omni_owner_for('admin') IS NULL OR p_enabled IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_enabled THEN RAISE EXCEPTION 'Habilitá la respuesta automática por conversación'; END IF;
  RETURN jsonb_build_object('ok',true);
END $$;

-- Do not deliver replies prepared before explicit consent was introduced.
UPDATE public.omni_settings SET auto_scope_all=false;
UPDATE public.omni_outbox SET status='cancelled',error_code='contact_opt_in_required'
  WHERE auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
UPDATE public.omni_conversations SET control='human',auto_paused=true,auto_scope_managed=false,version=version+1
  WHERE auto_scope_managed;
UPDATE public.omni_suggestions SET status='invalid' WHERE status<>'invalid'
  AND conversation_id IN (SELECT id FROM public.omni_conversations WHERE auto_paused);

CREATE FUNCTION public.omni_contact_auto_reply(p_conversation uuid,p_enabled boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid := omni_owner_for('admin'); c omni_conversations%ROWTYPE;
BEGIN
  IF own IS NULL OR p_enabled IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  SELECT * INTO c FROM omni_conversations WHERE id=p_conversation AND owner_uid=own FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversación inexistente'; END IF;
  IF p_enabled AND NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=own AND suggestions_enabled)
    THEN RAISE EXCEPTION 'Habilitá las sugerencias de IA en Canales'; END IF;
  UPDATE omni_conversations SET auto_reply_allowed=p_enabled,auto_paused=NOT p_enabled,
    auto_scope_managed=false,control=CASE WHEN p_enabled THEN 'suggest' ELSE 'human' END,
    assigned_uid=CASE WHEN p_enabled THEN NULL ELSE assigned_uid END,version=version+1 WHERE id=c.id;
  UPDATE omni_suggestions SET status='invalid' WHERE conversation_id=c.id AND status<>'invalid';
  UPDATE omni_outbox SET status='cancelled',error_code='contact_scope_changed'
    WHERE conversation_id=c.id AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id)
    VALUES(own,auth.uid(),CASE WHEN p_enabled THEN 'contact_auto_enabled' ELSE 'contact_auto_disabled' END,c.id::text);
  RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.omni_contact_auto_reply(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.omni_contact_auto_reply(uuid,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.omni_auto_prepare(p_owner uuid)
 RETURNS TABLE(outbox_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE candidate record; s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; p jsonb; n integer; pid uuid; price numeric; photo text; caption text; codex boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND auto_reply_enabled AND suggestions_enabled
    AND auto_reply_since IS NOT NULL) THEN RETURN; END IF;
  -- Lock the conversation before queueing. This matches the operator and webhook lock order.
  FOR candidate IN
    SELECT x.id AS suggestion_id, cv.id AS conversation_id
    FROM omni_suggestions x JOIN omni_conversations cv ON cv.id=x.conversation_id AND cv.owner_uid=x.owner_uid
      JOIN omni_settings cfg ON cfg.owner_uid=x.owner_uid
    WHERE x.owner_uid=p_owner AND x.status='ready' AND x.available_at<=now() AND x.answer IS NOT NULL
      AND length(btrim(x.answer)) BETWEEN 2 AND 1000
      AND x.created_at >= greatest(cfg.auto_reply_since,now()-interval '10 minutes')
      AND cv.control='suggest' AND cv.auto_reply_allowed AND NOT cv.auto_paused AND cv.version=x.version
      AND NOT EXISTS (SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.request_key=x.id)
    ORDER BY x.created_at DESC LIMIT 10 FOR UPDATE OF cv SKIP LOCKED
  LOOP
    SELECT * INTO c FROM omni_conversations WHERE id=candidate.conversation_id AND owner_uid=p_owner;
    SELECT * INTO s FROM omni_suggestions WHERE id=candidate.suggestion_id AND owner_uid=p_owner;
    IF c.control='suggest' AND c.auto_reply_allowed AND NOT c.auto_paused AND c.version=s.version AND s.status='ready'
      AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND auto_reply_enabled AND suggestions_enabled
        AND s.created_at >= auto_reply_since)
      AND EXISTS (SELECT 1 FROM omni_messages WHERE conversation_id=c.id AND direction='incoming'
        AND status <> 'deleted' AND occurred_at > now()-interval '24 hours')
    THEN
      SELECT agent_text_model IN ('codex-luna','codex-sol','codex-astra') INTO codex FROM omni_settings WHERE owner_uid=p_owner;
      INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id,auto_image_order)
        VALUES(p_owner,c.id,s.id,btrim(s.answer),s.id,CASE WHEN codex THEN 0 ELSE NULL END) ON CONFLICT(owner_uid,request_key) DO NOTHING;
      IF FOUND AND EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock AND agent_share_images)
        AND jsonb_typeof(s.sources->'products')='array'
        AND (NOT codex OR public.omni_agent_should_share_images((
          SELECT m.body FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=c.id
            AND m.direction='incoming' AND m.status<>'deleted' AND m.body IS NOT NULL
          ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1
        ))) THEN
        n:=CASE WHEN codex THEN 1 ELSE 0 END;
        FOR p IN SELECT value FROM jsonb_array_elements(s.sources->'products') WITH ORDINALITY AS items(value,position) ORDER BY position LIMIT 12 LOOP
          IF coalesce(p->>'id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            OR coalesce(p->>'price','') !~ '^[0-9]+(\.[0-9]+)?$' THEN CONTINUE; END IF;
          pid:=(p->>'id')::uuid; price:=(p->>'price')::numeric;
          photo:=omni_agent_photo(p_owner,pid,price);
          caption:=left(p->>'name',140)||' - $ '||omni_agent_price(price)||CASE WHEN photo IS NULL THEN ' (foto no disponible)' ELSE '' END;
          IF n=0 THEN
            UPDATE omni_outbox SET body=caption,auto_product_id=pid,auto_product_price=price,auto_image_order=0
              WHERE owner_uid=p_owner AND request_key=s.id;
          ELSE
            INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id,auto_product_id,auto_product_price,auto_image_order,available_at)
              VALUES(p_owner,c.id,gen_random_uuid(),caption,s.id,pid,price,n,now()+make_interval(secs=>n));
          END IF;
          n:=n+1;
        END LOOP;
      END IF;
    END IF;
  END LOOP;
  RETURN QUERY SELECT o.id FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.auto_suggestion_id IS NOT NULL
    AND o.status IN ('pending','retry') AND o.available_at <= now()
    ORDER BY o.available_at,o.created_at LIMIT 5;
END $function$;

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
      AND c.control = 'suggest' AND c.auto_reply_allowed AND NOT c.auto_paused AND s.created_at >= cfg.auto_reply_since
  ) THEN
    UPDATE omni_outbox SET status = 'cancelled', error_code = 'auto_control_changed' WHERE id = o.id;
    RETURN NULL;
  END IF;
  IF o.auto_image_order IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid=p_owner AND auto_suggestion_id=o.auto_suggestion_id
      AND auto_image_order<o.auto_image_order AND status IN ('failed','cancelled')
  ) THEN UPDATE omni_outbox SET status='cancelled',error_code='previous_photo_failed' WHERE id=o.id; RETURN NULL; END IF;
  IF o.auto_image_order IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid=p_owner AND auto_suggestion_id=o.auto_suggestion_id
      AND auto_image_order<o.auto_image_order AND status<>'accepted'
  ) THEN RETURN NULL; END IF;
  IF o.auto_product_id IS NOT NULL AND omni_agent_photo(p_owner,o.auto_product_id,o.auto_product_price) IS NULL THEN
    IF o.auto_image_order=0 THEN
      UPDATE omni_outbox SET auto_product_id=NULL,auto_product_price=NULL WHERE id=o.id;
      o.auto_product_id:=NULL;
    ELSE
      UPDATE omni_outbox SET status='cancelled',error_code='product_changed' WHERE id=o.id; RETURN NULL;
    END IF;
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
    'isReply',o.reply_to_external_id IS NOT NULL,'channel',a.channel,'productImageUrl',CASE WHEN o.auto_product_id IS NOT NULL THEN omni_agent_photo(p_owner,o.auto_product_id,o.auto_product_price) END);
END;
$function$;

NOTIFY pgrst, 'reload schema';
