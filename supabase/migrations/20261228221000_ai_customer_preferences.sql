-- Optional cross-visit preferences. Only an explicitly confirmed CRM link
-- identifies a customer. No name or phone matching is performed.
BEGIN;
CREATE TABLE ai_customer_memory_policy (
  owner_uid uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_customer_preferences (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  key text NOT NULL CHECK(key IN ('color','entrega')),
  value text, source_message_id uuid REFERENCES omni_messages(id) ON DELETE CASCADE,
  blocked boolean NOT NULL DEFAULT false, observed_at timestamptz NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY(owner_uid,customer_id,key),
  CHECK((blocked AND value IS NULL AND source_message_id IS NULL AND expires_at IS NULL)
    OR (NOT blocked AND expires_at IS NOT NULL AND
      ((key='color' AND value IN ('azul','rojo','verde','negro','blanco','rosa','violeta','gris','amarillo','naranja'))
        OR (key='entrega' AND value IN ('retiro','envio')))))
);
ALTER TABLE ai_customer_memory_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_customer_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_customer_memory_policy,ai_customer_preferences FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_customer_memory_policy,ai_customer_preferences TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_customer_memory_policy
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_customer_preferences
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');

-- This deliberately accepts a small set of explicit statements. No free text
-- or sensitive attributes are retained by the preference store.
CREATE FUNCTION ai_customer_preference_extract(p_text text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE t text; m text[];
BEGIN
  t:=lower(btrim(coalesce(p_text,'')));
  t:=translate(t,'áéíóúü','aeiouu');
  t:=regexp_replace(t,'[.!¡?¿]+$','','g');
  m:=regexp_match(t,'^(prefiero|me gusta|me gustan) (el |los )?(color |colores )?(azul|rojo|verde|negro|blanco|rosa|violeta|gris|amarillo|naranja)$');
  IF m IS NOT NULL THEN RETURN jsonb_build_object('key','color','value',m[4]); END IF;
  IF t IN ('prefiero retirar en el local','prefiero retiro en el local','prefiero retirar por el local') THEN
    RETURN '{"key":"entrega","value":"retiro"}'; END IF;
  IF t IN ('prefiero envio a domicilio','prefiero envio','prefiero que me lo envien a domicilio') THEN
    RETURN '{"key":"entrega","value":"envio"}'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION ai_customer_preference_extract(text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION ai_customer_memory_invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid; cust uuid;
BEGIN
  IF TG_OP='DELETE' THEN own:=OLD.owner_uid;cust:=OLD.customer_id;
  ELSE own:=NEW.owner_uid;cust:=NEW.customer_id; END IF;
  UPDATE omni_suggestions s SET status='invalid',worker_id=NULL,lease_until=NULL
    FROM omni_conversations c WHERE c.owner_uid=own AND c.customer_id=cust
      AND s.owner_uid=c.owner_uid AND s.conversation_id=c.id AND s.status IN ('pending','processing','ready');
  UPDATE omni_outbox o SET status='cancelled',error_code='preference_changed'
    FROM omni_conversations c WHERE c.owner_uid=own AND c.customer_id=cust AND o.owner_uid=c.owner_uid
      AND o.conversation_id=c.id AND o.auto_suggestion_id IS NOT NULL AND o.status IN ('pending','retry');
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_customer_memory_invalidate AFTER INSERT OR UPDATE OR DELETE ON ai_customer_preferences
  FOR EACH ROW EXECUTE FUNCTION ai_customer_memory_invalidate();

CREATE FUNCTION ai_customer_preference_capture() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cust uuid; pref jsonb; enabled bool;
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM ai_customer_preferences WHERE owner_uid=OLD.owner_uid AND source_message_id=OLD.id;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF (OLD.body,OLD.direction,OLD.status='deleted',OLD.occurred_at) IS NOT DISTINCT FROM
       (NEW.body,NEW.direction,NEW.status='deleted',NEW.occurred_at) THEN RETURN NEW; END IF;
    DELETE FROM ai_customer_preferences WHERE owner_uid=OLD.owner_uid AND source_message_id=OLD.id;
  END IF;
  IF NEW.direction<>'incoming' OR NEW.status NOT IN ('received','read','delivered')
    OR NEW.occurred_at<now()-interval '24 hours' OR NEW.occurred_at>now()+interval '5 minutes' THEN RETURN NEW; END IF;
  SELECT p.enabled INTO enabled FROM ai_customer_memory_policy p WHERE p.owner_uid=NEW.owner_uid FOR SHARE;
  IF enabled IS NOT TRUE THEN RETURN NEW; END IF;
  SELECT c.customer_id INTO cust FROM omni_conversations c JOIN customers u ON u.id=c.customer_id AND u.user_id=c.owner_uid
    WHERE c.owner_uid=NEW.owner_uid AND c.id=NEW.conversation_id AND EXISTS(
      SELECT 1 FROM omni_crm_proposals p WHERE p.owner_uid=c.owner_uid AND p.conversation_id=c.id
        AND p.kind='link' AND p.status='confirmed' AND p.result_id=c.customer_id AND p.created_at<=NEW.occurred_at);
  IF cust IS NULL THEN RETURN NEW; END IF;
  pref:=ai_customer_preference_extract(NEW.body);
  IF pref IS NULL THEN RETURN NEW; END IF;
  INSERT INTO ai_customer_preferences(owner_uid,customer_id,key,value,source_message_id,observed_at,expires_at)
    VALUES(NEW.owner_uid,cust,pref->>'key',pref->>'value',NEW.id,NEW.occurred_at,NEW.occurred_at+interval '90 days')
  ON CONFLICT(owner_uid,customer_id,key) DO UPDATE SET value=excluded.value,source_message_id=excluded.source_message_id,
    observed_at=excluded.observed_at,expires_at=excluded.expires_at
    WHERE NOT ai_customer_preferences.blocked AND ai_customer_preferences.observed_at<excluded.observed_at
      AND ai_customer_preferences.source_message_id IS NOT NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_customer_preference_capture AFTER INSERT OR UPDATE OF body,direction,status,occurred_at OR DELETE
  ON omni_messages FOR EACH ROW EXECUTE FUNCTION ai_customer_preference_capture();

CREATE FUNCTION ai_customer_preferences_manage(p_action text,p_customer uuid DEFAULT NULL,p_key text DEFAULT NULL,p_value text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); result jsonb; enabled bool;
BEGIN
  IF own IS NULL OR auth.uid() IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'Módulo no disponible'; END IF;
  IF p_action NOT IN ('list','enable','disable','set','forget','allow') OR p_action IS NULL THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  IF p_action IN ('enable','disable') THEN
    INSERT INTO ai_customer_memory_policy(owner_uid,enabled) VALUES(own,p_action='enable')
      ON CONFLICT(owner_uid) DO UPDATE SET enabled=excluded.enabled,updated_at=now();
    IF p_action='disable' THEN DELETE FROM ai_customer_preferences WHERE owner_uid=own; END IF;
  END IF;
  SELECT coalesce((SELECT p.enabled FROM ai_customer_memory_policy p WHERE p.owner_uid=own),false) INTO enabled;
  IF p_action IN ('set','forget','allow') THEN
    IF NOT enabled OR p_key IS NULL OR p_key NOT IN ('color','entrega')
      OR NOT EXISTS(SELECT 1 FROM customers WHERE id=p_customer AND user_id=own) THEN RAISE EXCEPTION 'Preferencia inválida'; END IF;
    IF p_action='allow' THEN
      DELETE FROM ai_customer_preferences WHERE owner_uid=own AND customer_id=p_customer AND key=p_key AND blocked;
    ELSIF p_action='forget' THEN
      INSERT INTO ai_customer_preferences(owner_uid,customer_id,key,blocked,observed_at) VALUES(own,p_customer,p_key,true,now())
      ON CONFLICT(owner_uid,customer_id,key) DO UPDATE SET value=NULL,source_message_id=NULL,blocked=true,expires_at=NULL,observed_at=now();
    ELSE
      IF p_value IS NULL OR NOT ((p_key='color' AND p_value IN ('azul','rojo','verde','negro','blanco','rosa','violeta','gris','amarillo','naranja'))
        OR (p_key='entrega' AND p_value IN ('retiro','envio'))) THEN RAISE EXCEPTION 'Valor inválido'; END IF;
      INSERT INTO ai_customer_preferences(owner_uid,customer_id,key,value,observed_at,expires_at)
        VALUES(own,p_customer,p_key,p_value,now(),now()+interval '90 days')
      ON CONFLICT(owner_uid,customer_id,key) DO UPDATE SET value=excluded.value,source_message_id=NULL,
        blocked=false,observed_at=excluded.observed_at,expires_at=excluded.expires_at;
    END IF;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('key',key,'value',value,'blocked',blocked,'expires_at',expires_at)),'[]')
    INTO result FROM ai_customer_preferences WHERE owner_uid=own AND customer_id=p_customer;
  RETURN jsonb_build_object('enabled',enabled,'preferences',result);
END $$;
REVOKE ALL ON FUNCTION ai_customer_preferences_manage(text,uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_customer_preferences_manage(text,uuid,text,text) TO authenticated;

CREATE FUNCTION ai_customer_link_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF OLD.customer_id IS DISTINCT FROM NEW.customer_id THEN
    DELETE FROM ai_customer_preferences p USING omni_messages m
      WHERE p.owner_uid=OLD.owner_uid AND p.customer_id=OLD.customer_id AND p.source_message_id=m.id
        AND m.owner_uid=OLD.owner_uid AND m.conversation_id=OLD.id;
    UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
      WHERE owner_uid=NEW.owner_uid AND conversation_id=NEW.id AND status IN ('pending','processing','ready');
    UPDATE omni_outbox SET status='cancelled',error_code='customer_link_changed'
      WHERE owner_uid=NEW.owner_uid AND conversation_id=NEW.id AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_customer_link_changed AFTER UPDATE OF customer_id ON omni_conversations
  FOR EACH ROW EXECUTE FUNCTION ai_customer_link_changed();
REVOKE ALL ON FUNCTION ai_customer_link_changed() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION ai_customer_preferences_read(p_owner uuid,p_conversation uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('key',p.key,'value',p.value) ORDER BY p.key),'[]')
  FROM ai_customer_preferences p JOIN omni_conversations c ON c.owner_uid=p.owner_uid AND c.customer_id=p.customer_id
  JOIN customers u ON u.user_id=p.owner_uid AND u.id=p.customer_id
  JOIN ai_customer_memory_policy policy ON policy.owner_uid=p.owner_uid AND policy.enabled
  WHERE p.owner_uid=p_owner AND c.id=p_conversation AND NOT p.blocked AND p.expires_at>now()
    AND EXISTS(SELECT 1 FROM omni_crm_proposals link WHERE link.owner_uid=c.owner_uid AND link.conversation_id=c.id
      AND link.kind='link' AND link.status='confirmed' AND link.result_id=c.customer_id)
$$;
REVOKE ALL ON FUNCTION ai_customer_preferences_read(uuid,uuid),ai_customer_memory_invalidate(),ai_customer_preference_capture()
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_customer_preferences_read(uuid,uuid) TO service_role;

ALTER FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RENAME TO omni_suggestion_context_before_preferences;
REVOKE ALL ON FUNCTION omni_suggestion_context_before_preferences(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; conv uuid; prefs jsonb;
BEGIN
  result:=omni_suggestion_context_before_preferences(p_owner,p_worker,p_id,p_payload);
  IF result IS NULL OR coalesce(p_payload->>'unified_protocol','')<>'2'
    OR NOT EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN RETURN result; END IF;
  SELECT conversation_id INTO conv FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id;
  prefs:=ai_customer_preferences_read(p_owner,conv);
  UPDATE omni_suggestions SET sources=coalesce(sources,'{}'::jsonb)||jsonb_build_object('preferences',prefs)
    WHERE owner_uid=p_owner AND id=p_id;
  RETURN result||jsonb_build_object('preferences',prefs);
END $$;
REVOKE ALL ON FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;
-- Revalidate the snapshot when a suggestion finishes and immediately before
-- automatic dispatch. Expiration can occur without a database write.
CREATE FUNCTION ai_customer_preferences_finish_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.status='ready' AND OLD.status='processing' AND NEW.sources ? 'preferences'
    AND NEW.sources->'preferences' IS DISTINCT FROM ai_customer_preferences_read(NEW.owner_uid,NEW.conversation_id)
    THEN RAISE EXCEPTION 'Las preferencias cambiaron'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_customer_preferences_finish_guard BEFORE UPDATE OF status ON omni_suggestions
  FOR EACH ROW EXECUTE FUNCTION ai_customer_preferences_finish_guard();
ALTER FUNCTION omni_outbox_claim(uuid,uuid) RENAME TO omni_outbox_claim_before_preferences;
REVOKE ALL ON FUNCTION omni_outbox_claim_before_preferences(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION omni_outbox_claim(p_owner uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o omni_outbox%ROWTYPE; s omni_suggestions%ROWTYPE;
BEGIN
  SELECT * INTO o FROM omni_outbox WHERE owner_uid=p_owner AND id=p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM omni_conversations WHERE owner_uid=p_owner AND id=o.conversation_id FOR UPDATE;
  SELECT * INTO o FROM omni_outbox WHERE owner_uid=p_owner AND id=p_id FOR UPDATE;
  IF o.auto_suggestion_id IS NOT NULL AND o.status IN ('pending','retry') THEN
    SELECT * INTO s FROM omni_suggestions WHERE owner_uid=p_owner AND id=o.auto_suggestion_id;
    IF FOUND AND s.sources ? 'preferences' AND s.sources->'preferences' IS DISTINCT FROM
      ai_customer_preferences_read(p_owner,o.conversation_id) THEN
      UPDATE omni_outbox SET status='cancelled',error_code='preference_expired' WHERE id=o.id;
      UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL WHERE id=s.id;
      RETURN NULL;
    END IF;
  END IF;
  RETURN omni_outbox_claim_before_preferences(p_owner,p_id);
END $$;
REVOKE ALL ON FUNCTION ai_customer_preferences_finish_guard(),omni_outbox_claim(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION omni_outbox_claim(uuid,uuid) TO service_role;
CREATE INDEX ai_customer_preferences_expiry ON ai_customer_preferences(expires_at) WHERE NOT blocked;
CREATE FUNCTION ai_customer_preferences_expire() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE n integer;
BEGIN
  DELETE FROM ai_customer_preferences WHERE NOT blocked AND expires_at<=now();
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION ai_customer_preferences_expire() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_customer_preferences_expire() TO service_role;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    IF EXISTS(SELECT 1 FROM cron.job WHERE jobname='ai-customer-preferences-expire') THEN
      PERFORM cron.unschedule((SELECT jobid FROM cron.job WHERE jobname='ai-customer-preferences-expire'));
    END IF;
    PERFORM cron.schedule('ai-customer-preferences-expire','17 * * * *','SELECT public.ai_customer_preferences_expire()');
  END IF;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
