-- Use the linked Codex account for generated omnichannel answers by default.
ALTER TABLE public.omni_settings ALTER COLUMN agent_text_model SET DEFAULT 'codex-luna';
ALTER TABLE public.omni_settings DROP CONSTRAINT omni_settings_agent_text_model_check;
ALTER TABLE public.omni_settings ADD CONSTRAINT omni_settings_agent_text_model_check
  CHECK (agent_text_model IN ('qwen-0.6b','qwen-1.7b','codex-luna','codex-sol','codex-astra'));
UPDATE public.omni_settings s SET agent_text_model='codex-luna'
WHERE s.auto_reply_enabled
  AND EXISTS (SELECT 1 FROM public.ai_bridge_devices d WHERE d.user_id=s.owner_uid AND d.revoked_at IS NULL
    AND d.last_seen_at>now()-interval '3 minutes');

CREATE OR REPLACE FUNCTION public.omni_agent_settings(p_config jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE own uuid := omni_owner_for('admin'); f jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF jsonb_typeof(p_config) IS DISTINCT FROM 'object'
    OR (p_config ? 'photoBatchSize' AND (jsonb_typeof(p_config->'photoBatchSize') IS DISTINCT FROM 'number'
      OR coalesce(p_config->>'photoBatchSize','') !~ '^(1[0-2]|[1-9])$'))
    OR (p_config ? 'textModel' AND (jsonb_typeof(p_config->'textModel') IS DISTINCT FROM 'string' OR p_config->>'textModel' NOT IN ('qwen-0.6b','qwen-1.7b','codex-luna','codex-sol','codex-astra')))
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
  INSERT INTO omni_settings(owner_uid,agent_full_stock,agent_share_images,agent_greeting,agent_fallback,agent_faq,agent_multimedia_enabled,agent_photo_batch_size,agent_text_model)
    VALUES(own,(p_config->>'fullStock')::boolean,(p_config->>'shareImages')::boolean,btrim(p_config->>'greeting'),btrim(p_config->>'fallback'),p_config->'faq',coalesce((p_config->>'multimedia')::boolean,false),coalesce((p_config->>'photoBatchSize')::integer,8),coalesce(p_config->>'textModel','codex-luna'))
  ON CONFLICT(owner_uid) DO UPDATE SET agent_full_stock=excluded.agent_full_stock,
    agent_share_images=excluded.agent_share_images,agent_greeting=excluded.agent_greeting,
    agent_fallback=excluded.agent_fallback,agent_faq=excluded.agent_faq,
    agent_text_model=CASE WHEN p_config ? 'textModel' THEN excluded.agent_text_model ELSE omni_settings.agent_text_model END,
    agent_photo_batch_size=CASE WHEN p_config ? 'photoBatchSize' THEN excluded.agent_photo_batch_size ELSE omni_settings.agent_photo_batch_size END,
    agent_multimedia_enabled=CASE WHEN p_config ? 'multimedia' THEN excluded.agent_multimedia_enabled ELSE omni_settings.agent_multimedia_enabled END;
  IF p_config ? 'multimedia' AND NOT (p_config->>'multimedia')::boolean THEN
    UPDATE omni_agent_media_workers SET last_seen_at='-infinity' WHERE owner_uid=own;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,auth.uid(),'agent_training_updated',NULL);
  RETURN '{"ok":true}'::jsonb;
END $function$;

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
    RETURN jsonb_build_object('id',s.id,'question',coalesce(q,''),'media',media,'history',omni_agent_chat_history(p_owner,c.id),'model',coalesce((SELECT agent_text_model FROM omni_settings WHERE owner_uid=p_owner),'codex-luna'));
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
      lease_until = now() + interval '20 minutes' WHERE id = s.id;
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
