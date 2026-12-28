ALTER TABLE public.omni_settings ADD COLUMN agent_multimedia_enabled boolean NOT NULL DEFAULT false;
-- Media processing is advertised only after the local Bridge passes its self-test.
CREATE TABLE public.omni_agent_media_workers (
  worker_id uuid PRIMARY KEY REFERENCES public.ai_bridge_devices(id) ON DELETE CASCADE,
  owner_uid uuid NOT NULL, last_seen_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.omni_agent_media_workers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_agent_media_workers FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.omni_agent_media_workers TO service_role;

CREATE FUNCTION public.omni_agent_media_list(p_owner uuid,p_conversation uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('messageId',id,'index',idx,'kind',kind) ORDER BY occurred_at DESC,idx),'[]'::jsonb)
  FROM (
    SELECT m.id,m.occurred_at,CASE WHEN a->>'index' ~ '^[0-9]{1,2}$' THEN (a->>'index')::int END idx,a->>'type' kind
    FROM omni_messages m CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(m.attachments)='array' THEN m.attachments ELSE '[]'::jsonb END) a
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='incoming' AND m.status<>'deleted'
      AND m.occurred_at>=now()-interval '10 minutes'
      AND m.occurred_at>coalesce((SELECT max(o.occurred_at) FROM omni_messages o WHERE o.conversation_id=p_conversation AND o.direction='outgoing'),'-infinity'::timestamptz)
      AND a->>'type' IN ('audio','image','video','sticker') AND a->>'index' ~ '^([0-9]|1[0-9])$'
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 3
  ) recent
$$;
CREATE FUNCTION public.omni_agent_media_ref(p_owner uuid,p_worker uuid,p_suggestion uuid,p_message uuid,p_index integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF p_index NOT BETWEEN 0 AND 19 OR NOT EXISTS (
    SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL
  ) THEN RETURN NULL; END IF;
  SELECT jsonb_build_object('conversationId',c.external_id,'messageId',m.external_id,'accountId',a.account_id,
    'channel',a.channel,'attachment',att.value) INTO result
  FROM omni_suggestions s JOIN omni_conversations c ON c.id=s.conversation_id AND c.owner_uid=p_owner
    JOIN omni_messages m ON m.id=p_message AND m.conversation_id=c.id AND m.owner_uid=p_owner
    JOIN omni_connections a ON a.id=c.connection_id AND a.owner_uid=p_owner AND a.status='connected'
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.attachments)='array' THEN m.attachments ELSE '[]'::jsonb END) att
  WHERE s.id=p_suggestion AND s.owner_uid=p_owner AND s.worker_id=p_worker AND s.status='processing' AND s.lease_until>now()
    AND c.control='suggest' AND c.version=s.version AND m.direction='incoming' AND m.status<>'deleted'
    AND att.value->>'index'=p_index::text AND att.value->>'type' IN ('audio','image','video','sticker')
    AND omni_agent_media_list(p_owner,c.id) @> jsonb_build_array(jsonb_build_object('messageId',p_message,'index',p_index))
  LIMIT 1;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.omni_agent_media_list(uuid,uuid),public.omni_agent_media_ref(uuid,uuid,uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_media_list(uuid,uuid),public.omni_agent_media_ref(uuid,uuid,uuid,uuid,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text, p_owner uuid, p_worker uuid, p_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; media jsonb := '[]'; v_sources jsonb := '[]'; v_products jsonb := '[]';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id = p_worker AND user_id = p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND suggestions_enabled) THEN RETURN NULL; END IF;
  IF p_action='claim_v2' AND NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_multimedia_enabled) THEN
    UPDATE omni_agent_media_workers SET last_seen_at='-infinity' WHERE worker_id=p_worker;
    p_action:='claim';
  END IF;
  IF p_action IN ('claim','claim_v2') THEN
    IF p_action='claim_v2' THEN
      INSERT INTO omni_agent_media_workers(worker_id,owner_uid,last_seen_at) VALUES(p_worker,p_owner,now())
      ON CONFLICT(worker_id) DO UPDATE SET last_seen_at=excluded.last_seen_at
        WHERE omni_agent_media_workers.last_seen_at<now()-interval '60 seconds';
    END IF;
    SELECT s1.* INTO s FROM omni_suggestions s1 JOIN omni_conversations c1 ON c1.id = s1.conversation_id
      WHERE s1.owner_uid = p_owner AND c1.control = 'suggest' AND c1.version = s1.version
        AND (p_action='claim_v2' OR NOT EXISTS (
          SELECT 1 FROM omni_agent_media_workers WHERE owner_uid=p_owner AND last_seen_at>now()-interval '3 minutes'
        ) OR omni_agent_media_list(p_owner,s1.conversation_id)='[]'::jsonb)
        AND s1.available_at <= now() AND (s1.status = 'pending' OR (s1.status = 'processing' AND s1.lease_until < now()))
      ORDER BY s1.available_at FOR UPDATE OF s1 SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE omni_suggestions SET status = 'processing', worker_id = p_worker, lease_until = now() + CASE WHEN p_action='claim_v2' THEN interval '10 minutes' ELSE interval '3 minutes' END WHERE id = s.id;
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
  IF p_action IN ('claim','claim_v2') THEN
    IF p_action='claim_v2' THEN media:=omni_agent_media_list(p_owner,c.id); END IF;
    IF (q IS NULL OR btrim(q) = '') AND jsonb_array_length(media)=0 THEN
      IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
        UPDATE omni_suggestions SET status = 'ready', answer = coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),'¿Podés contarme un poco más sobre lo que necesitás?'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
      ELSE
        UPDATE omni_suggestions SET status = 'failed', lease_until = NULL, worker_id = NULL WHERE id = s.id;
      END IF;
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('id',s.id,'question',coalesce(q,''),'media',media);
  ELSIF p_action = 'context' THEN
    IF length(btrim(coalesce(p_payload->>'question',''))) BETWEEN 2 AND 1500 THEN
      q:=btrim(p_payload->>'question');
    END IF;
    IF jsonb_typeof(p_payload->'embedding') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_payload->'embedding') <> 384
      OR coalesce(p_payload->>'model','') <> 'Xenova/multilingual-e5-small' THEN RAISE EXCEPTION 'Embedding inválido'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('title',m.title,'section_path',m.section_path,'content',left(m.content,1200))
      ORDER BY m.score DESC),'[]') INTO v_sources FROM (
      SELECT * FROM knowledge_match_chunks(p_owner,(p_payload->'embedding')::text::extensions.vector,q,5,
        '{"catalog_bot":true}'::jsonb,p_payload->>'model') x
      WHERE x.text_rank > 0 OR coalesce(x.similarity,0) >= 0.35 ORDER BY x.score DESC LIMIT 3
    ) m;
    IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock) THEN
      v_products:=omni_agent_stock_context(p_owner,q);
    ELSE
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
    END IF;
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
          THEN coalesce((SELECT agent_greeting FROM omni_settings WHERE owner_uid=p_owner),'¡Hola! ¿En qué te puedo ayudar?')
          ELSE coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),'¿Podés contarme un poco más sobre lo que necesitás?') END,
        lease_until = NULL, worker_id = NULL WHERE id = s.id;
    ELSE
      UPDATE omni_suggestions SET status = 'failed', answer = NULL, lease_until = NULL, worker_id = NULL WHERE id = s.id;
    END IF;
    RETURN jsonb_build_object('ok',true);
  END IF;
  RAISE EXCEPTION 'Acción inválida';
END;
$function$;


CREATE OR REPLACE FUNCTION public.omni_agent_apply_fast() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q text; result jsonb;
BEGIN
  IF NEW.status <> 'pending' OR NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND auto_reply_enabled AND suggestions_enabled AND agent_full_stock) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM omni_agent_media_workers WHERE owner_uid=NEW.owner_uid AND last_seen_at>now()-interval '3 minutes')
    AND omni_agent_media_list(NEW.owner_uid,NEW.conversation_id)<>'[]'::jsonb THEN RETURN NEW; END IF;
  SELECT left(string_agg(body,E'\n' ORDER BY occurred_at,id),1500) INTO q FROM (
    SELECT m.body,m.occurred_at,m.id FROM omni_messages m WHERE m.conversation_id=NEW.conversation_id
      AND m.direction='incoming' AND m.status<>'deleted' AND m.body IS NOT NULL
      AND m.occurred_at>coalesce((SELECT max(o.occurred_at) FROM omni_messages o WHERE o.conversation_id=NEW.conversation_id AND o.direction='outgoing'),'-infinity'::timestamptz)
      AND m.occurred_at>=(SELECT max(i.occurred_at)-interval '10 minutes' FROM omni_messages i WHERE i.conversation_id=NEW.conversation_id AND i.direction='incoming')
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 5
  ) recent;
  result := omni_agent_fast_answer(NEW.owner_uid,q);
  IF result IS NOT NULL THEN
    UPDATE omni_suggestions SET status='ready',answer=result->>'answer',available_at=now()+interval '1 second',
      sources=jsonb_build_object('documents','[]'::jsonb,'products',result->'products') WHERE id=NEW.id;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.omni_agent_settings(p_config jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid := omni_owner_for('admin'); f jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF jsonb_typeof(p_config) IS DISTINCT FROM 'object'
    OR (p_config ? 'multimedia' AND jsonb_typeof(p_config->'multimedia') IS DISTINCT FROM 'boolean')
    OR jsonb_typeof(p_config->'fullStock') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_config->'shareImages') IS DISTINCT FROM 'boolean'
    OR length(btrim(coalesce(p_config->>'greeting',''))) NOT BETWEEN 2 AND 300
    OR length(btrim(coalesce(p_config->>'fallback',''))) NOT BETWEEN 2 AND 300
    OR jsonb_typeof(p_config->'faq') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_config->'faq') > 40 THEN RAISE EXCEPTION 'Configuración inválida'; END IF;
  FOR f IN SELECT value FROM jsonb_array_elements(p_config->'faq') LOOP
    IF jsonb_typeof(f) IS DISTINCT FROM 'object'
      OR length(btrim(coalesce(f->>'question',''))) NOT BETWEEN 3 AND 200
      OR length(btrim(coalesce(f->>'answer',''))) NOT BETWEEN 2 AND 800 THEN RAISE EXCEPTION 'Pregunta inválida'; END IF;
  END LOOP;
  INSERT INTO omni_settings(owner_uid,agent_full_stock,agent_share_images,agent_greeting,agent_fallback,agent_faq,agent_multimedia_enabled)
    VALUES(own,(p_config->>'fullStock')::boolean,(p_config->>'shareImages')::boolean,btrim(p_config->>'greeting'),btrim(p_config->>'fallback'),p_config->'faq',coalesce((p_config->>'multimedia')::boolean,false))
  ON CONFLICT(owner_uid) DO UPDATE SET agent_full_stock=excluded.agent_full_stock,
    agent_share_images=excluded.agent_share_images,agent_greeting=excluded.agent_greeting,
    agent_fallback=excluded.agent_fallback,agent_faq=excluded.agent_faq,
    agent_multimedia_enabled=CASE WHEN p_config ? 'multimedia' THEN excluded.agent_multimedia_enabled ELSE omni_settings.agent_multimedia_enabled END;
  IF p_config ? 'multimedia' AND NOT (p_config->>'multimedia')::boolean THEN
    UPDATE omni_agent_media_workers SET last_seen_at='-infinity' WHERE owner_uid=own;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,auth.uid(),'agent_training_updated',NULL);
  RETURN '{"ok":true}'::jsonb;
END $$;
