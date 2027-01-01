-- Semantic routing for the attention worker. All entry points are service-role only.
CREATE TABLE public.omni_semantic_memory (
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES public.omni_conversations(id) ON DELETE CASCADE,
  audience text NOT NULL CHECK (audience IN ('retail','wholesale','unknown')),
  product_id uuid,
  locality text,
  version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_uid,conversation_id)
);
ALTER TABLE public.omni_semantic_memory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_semantic_memory FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.omni_semantic_memory TO service_role;

CREATE FUNCTION public.ai_omni_semantic_memory(p_owner uuid,p_worker uuid,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; m omni_semantic_memory%ROWTYPE; n text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT x.* INTO s FROM omni_suggestions x JOIN omni_conversations c ON c.id=x.conversation_id
    WHERE x.id=p_id AND x.owner_uid=p_owner AND x.worker_id=p_worker AND x.status='processing'
      AND x.lease_until>now() AND c.owner_uid=p_owner AND c.control='suggest' AND c.version=x.version;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO m FROM omni_semantic_memory WHERE owner_uid=p_owner AND conversation_id=s.conversation_id;
  IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
  SELECT name INTO n FROM products WHERE user_id=p_owner AND id=m.product_id;
  RETURN jsonb_strip_nulls(jsonb_build_object('audience',m.audience,'productId',CASE WHEN n IS NOT NULL THEN m.product_id END,
    'productName',n,'locality',m.locality));
END $$;

-- A quote is usable only for a semantically identified retail delivery and a
-- locality supported by the customer's messages or previously confirmed memory.
CREATE OR REPLACE FUNCTION public.ai_omni_verified_local_delivery(p_owner uuid,p_conversation uuid,p_question text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE plan jsonb; city text; fee text; r record; parts text[]; n integer:=0; pending text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN RETURN NULL; END IF;
  SELECT s.sources->'semantic_plan' INTO plan FROM omni_suggestions s JOIN omni_conversations c
    ON c.id=s.conversation_id AND c.owner_uid=s.owner_uid
    WHERE s.owner_uid=p_owner AND s.conversation_id=p_conversation AND s.status='processing'
      AND s.lease_until>now() AND c.control='suggest' AND c.version=s.version
    ORDER BY s.created_at DESC LIMIT 1;
  IF plan IS NULL OR plan->>'intent'<>'delivery' OR plan->>'audience'<>'retail' THEN RETURN NULL; END IF;
  pending:=ai_omni_pending_question(p_owner,p_conversation);
  IF pending IS NULL OR omni_agent_normalize(pending) IS DISTINCT FROM omni_agent_normalize(p_question) THEN RETURN NULL; END IF;
  city:=nullif(btrim(plan->>'locality'),'');
  IF city IS NULL OR length(city)>80 THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
      AND direction='incoming' AND status<>'deleted' AND occurred_at>=now()-interval '24 hours'
      AND strpos(' '||omni_agent_normalize(body)||' ',' '||omni_agent_normalize(city)||' ')>0)
    AND NOT EXISTS (SELECT 1 FROM omni_semantic_memory WHERE owner_uid=p_owner AND conversation_id=p_conversation
      AND omni_agent_normalize(locality)=omni_agent_normalize(city)) THEN RETURN NULL; END IF;
  FOR r IN SELECT v.content FROM ai_teaching_assignments t JOIN ai_teaching_versions v
    ON (v.owner_uid,v.teaching_id,v.id)=(t.owner_uid,t.teaching_id,t.version_id)
    WHERE t.owner_uid=p_owner AND t.destination='atencion' AND NOT EXISTS
      (SELECT 1 FROM ai_teaching_expirations e WHERE e.owner_uid=p_owner AND e.version_id=v.id AND e.expires_at<=now())
  LOOP
    parts:=regexp_match(r.content,'^Tarifa vigente autorizada por [^:]+ para ventas minoristas: el envío a domicilio dentro de ([^.$:]{2,80}) cuesta \$([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{1,8})(?:[ .(]|$)');
    IF parts IS NOT NULL AND omni_agent_normalize(parts[1])=omni_agent_normalize(city) THEN
      n:=n+1; fee:=parts[2]; city:=parts[1];
    END IF;
  END LOOP;
  IF n<>1 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('localidad',city,'importe',fee,'answer','El envío dentro de '||city||' cuesta $'||fee||'.');
END $$;

CREATE FUNCTION public.ai_omni_semantic_context(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb,p_plan jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; m omni_semantic_memory%ROWTYPE;
  result jsonb; src jsonb; docs_dummy jsonb; stock_dummy numeric; state jsonb; payload jsonb; docs jsonb; quote jsonb; focus text; focus_id uuid; nm text;
  q text; city text; plan jsonb; rules jsonb; v_embedding extensions.vector;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT * INTO s FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id AND worker_id=p_worker
    AND status='processing' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM omni_conversations WHERE owner_uid=p_owner AND id=s.conversation_id;
  IF NOT FOUND OR c.control<>'suggest' OR c.version<>s.version THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_plan) IS DISTINCT FROM 'object' OR
    coalesce(p_plan->>'intent','') NOT IN ('product','delivery','purchase','information','photo','greeting','other') OR
    coalesce(p_plan->>'audience','') NOT IN ('retail','wholesale','unknown') OR
    coalesce(p_plan->>'reference','') NOT IN ('keep','new','none') OR
    length(coalesce(p_plan->>'productQuery',''))>180 OR length(coalesce(p_plan->>'locality',''))>80
    THEN RAISE EXCEPTION 'Invalid semantic plan'; END IF;
  SELECT * INTO m FROM omni_semantic_memory WHERE owner_uid=p_owner AND conversation_id=c.id;
  q:=ai_omni_pending_question(p_owner,c.id);
  IF omni_agent_normalize(coalesce(q,'')) IS DISTINCT FROM omni_agent_normalize(coalesce(p_payload->>'original_question',''))
    OR (q IS NULL AND coalesce(omni_agent_media_list(p_owner,c.id),'[]'::jsonb)='[]'::jsonb)
    THEN RETURN NULL; END IF;
  q:=coalesce(q,'');
  plan:=p_plan-'audienceQuote'-'productQuote'-'localityQuote';
  IF plan->>'audience'='wholesale' AND m.audience IS DISTINCT FROM 'wholesale' AND NOT EXISTS (
    SELECT 1 FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=c.id AND direction='incoming'
      AND status<>'deleted' AND occurred_at>=now()-interval '24 hours'
      AND nullif(omni_agent_normalize(p_plan->>'audienceQuote'),'') IS NOT NULL
      AND strpos(omni_agent_normalize(body),omni_agent_normalize(p_plan->>'audienceQuote'))>0)
    THEN plan:=jsonb_set(plan,'{audience}','"unknown"'); END IF;
  city:=nullif(btrim(plan->>'locality'),'');
  IF city IS NOT NULL AND NOT EXISTS (SELECT 1 FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=c.id
      AND direction='incoming' AND status<>'deleted' AND occurred_at>=now()-interval '24 hours'
      AND strpos(' '||omni_agent_normalize(body)||' ',' '||omni_agent_normalize(city)||' ')>0)
    AND omni_agent_normalize(m.locality) IS DISTINCT FROM omni_agent_normalize(city) THEN
    plan:=jsonb_set(plan,'{locality}','""'); city:=NULL;
  END IF;
  focus:=nullif(btrim(plan->>'productQuery'),'');
  IF plan->>'reference'='keep' AND m.product_id IS NOT NULL THEN
    SELECT id,name INTO focus_id,nm FROM products WHERE user_id=p_owner AND id=m.product_id;
    IF FOUND THEN focus:=nm; END IF;
  END IF;
  payload:=p_payload||jsonb_build_object('original_question',CASE WHEN focus IS NULL THEN q ELSE 'quiero ver '||focus END);
  result:=omni_suggestion_context_v2(p_owner,p_worker,p_id,payload);
  IF result IS NULL THEN RETURN NULL; END IF;
  SELECT sources INTO src FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id;
  -- Retrieve more candidates only from published, indexed attention grants.
  IF jsonb_typeof(p_payload->'embedding')='array' THEN v_embedding:=(p_payload->'embedding')::text::extensions.vector; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('document_id',x.document_id,'version_id',x.version_id,
    'title',x.title,'section_path',x.section_path,'content',left(x.content,1200)) ORDER BY x.score DESC),'[]'::jsonb)
    INTO docs FROM (
      SELECT k.* FROM knowledge_match_chunks(p_owner,v_embedding,coalesce(p_payload->>'question',q),20,
        jsonb_build_object('document_ids',coalesce((SELECT jsonb_agg(g.document_id::text)
          FROM ai_document_source_grants g JOIN knowledge_documents d ON d.user_id=g.owner_uid AND d.id=g.document_id
          WHERE g.owner_uid=p_owner AND g.destination='atencion' AND d.status='published' AND d.rag_enabled
            AND d.index_status='ready' AND d.published_version_id=g.version_id AND d.indexed_version_id=g.version_id
        ),'[]'::jsonb)),p_payload->>'model') k
      WHERE (k.text_rank>0 OR coalesce(k.similarity,0)>=0.35) AND EXISTS
        (SELECT 1 FROM ai_document_source_grants g WHERE g.owner_uid=p_owner AND g.document_id=k.document_id
          AND g.version_id=k.version_id AND g.destination='atencion')
      ORDER BY k.score DESC LIMIT 12
    ) x;
  rules:=ai_teaching_rules(p_owner,'atencion');
  state:=coalesce(result->'task_state','{}'::jsonb)-'search_notice'-'tarifa_envio'-'localidad_envio_confirmada';
  IF focus IS NULL THEN result:=jsonb_set(result,'{products}','[]'::jsonb); END IF;
  IF focus_id IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(e.value),'[]'::jsonb) INTO docs_dummy
      FROM jsonb_array_elements(coalesce(result->'products','[]'::jsonb)) e WHERE e.value->>'id'=focus_id::text;
    result:=jsonb_set(result,'{products}',docs_dummy);
    SELECT stock INTO stock_dummy FROM products WHERE user_id=p_owner AND id=focus_id;
    state:=state||jsonb_build_object('producto_seleccionado',nm,'disponibilidad_actual_verificada',
      CASE WHEN stock_dummy>0 THEN 'Disponible' ELSE 'Sin disponibilidad inmediata' END);
  END IF;
  SELECT sources INTO src FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id;
  src:=coalesce(src,'{}'::jsonb)||jsonb_build_object('documents',docs,'products',coalesce(result->'products','[]'::jsonb),
    'semantic_plan',plan,'semantic_rules',rules,'semantic_skills',coalesce(result->'skills','[]'::jsonb));
  UPDATE omni_suggestions SET sources=src WHERE id=p_id AND owner_uid=p_owner AND worker_id=p_worker AND status='processing';
  quote:=ai_omni_verified_local_delivery(p_owner,c.id,q);
  IF quote IS NOT NULL THEN
    state:=state||jsonb_build_object('localidad_envio_confirmada',quote->>'localidad','tarifa_envio','TARIFA_ENVIO_LOCAL_VERIFICADA');
    SELECT coalesce(jsonb_agg(CASE WHEN value #>> '{}' LIKE 'Tarifa vigente autorizada por % para ventas minoristas: el envío a domicilio dentro de %'
      THEN to_jsonb('La tarifa local está verificada. Para informarla escribí TARIFA_ENVIO_LOCAL_VERIFICADA como línea sola, sin importe.'::text)
      ELSE value END ORDER BY ordinality),'[]'::jsonb) INTO rules FROM jsonb_array_elements(rules) WITH ORDINALITY;
  END IF;
  state:=state||jsonb_build_object('intencion_actual',plan->>'intent','tipo_venta',plan->>'audience',
    'localidad_conocida',nullif(plan->>'locality',''),'referencia_producto',coalesce(nm,nullif(plan->>'productQuery','')));
  RETURN result||jsonb_build_object('sources',docs,'rules',rules,'task_state',state,'semantic_plan',plan);
END $$;

CREATE FUNCTION public.ai_omni_semantic_scope(p_owner uuid,p_worker uuid,p_id uuid,p_indexes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; src jsonb; key text; idxkey text; chosen jsonb; arr jsonb; x jsonb; i integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT o.* INTO s FROM omni_suggestions o JOIN omni_conversations c ON c.id=o.conversation_id AND c.owner_uid=o.owner_uid
    WHERE o.id=p_id AND o.owner_uid=p_owner AND o.worker_id=p_worker AND o.status='processing' AND o.lease_until>now()
      AND c.control='suggest' AND c.version=o.version FOR UPDATE OF o;
  IF NOT FOUND OR s.sources->'semantic_plan' IS NULL THEN RETURN jsonb_build_object('ok',false); END IF;
  src:=s.sources;
  FOR key,idxkey IN SELECT * FROM (VALUES ('documents','sourceIndexes'),('semantic_rules','ruleIndexes'),
      ('semantic_skills','skillIndexes')) t(a,b) LOOP
    arr:=coalesce(src->key,'[]'::jsonb); chosen:='[]'::jsonb;
    IF jsonb_typeof(p_indexes->idxkey) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid scope'; END IF;
    FOR x IN SELECT value FROM jsonb_array_elements(p_indexes->idxkey) LOOP
      IF jsonb_typeof(x)<>'number' OR (x::text !~ '^[0-9]{1,4}$') THEN RAISE EXCEPTION 'Invalid index'; END IF;
      i:=(x::text)::integer;
      IF i>=jsonb_array_length(arr) THEN RAISE EXCEPTION 'Invalid index'; END IF;
      chosen:=chosen||jsonb_build_array(arr->i);
    END LOOP;
    src:=jsonb_set(src,ARRAY[key],chosen);
  END LOOP;
  UPDATE omni_suggestions SET sources=src WHERE owner_uid=p_owner AND id=p_id;
  RETURN jsonb_build_object('ok',true);
END $$;

-- Existing worker with semantic turns prevented from bypassing Luna or
-- automatically sending generic fallback text.

CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text, p_owner uuid, p_worker uuid, p_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; media jsonb := '[]'; v_sources jsonb := '[]'; v_products jsonb := '[]'; v_live_availability jsonb; v_stock_answer text; v_delivery jsonb; v_answer text;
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
  q:=public.ai_omni_pending_question(p_owner,c.id);
  IF p_action IN ('claim','claim_v2') THEN
    IF p_action='claim_v2' THEN media:=omni_agent_media_list(p_owner,c.id); END IF;
    IF (q IS NULL OR btrim(q) = '') AND jsonb_array_length(media)=0 THEN
      IF coalesce(p_payload->>'semantic_protocol','')<>'1' AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
        UPDATE omni_suggestions SET status = 'ready', answer = coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),'¿Podés contarme un poco más sobre lo que necesitás?'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
      ELSE
        UPDATE omni_suggestions SET status = 'failed', lease_until = NULL, worker_id = NULL WHERE id = s.id;
      END IF;
      RETURN NULL;
    END IF;
    -- Verified availability-only requests do not need model inference. Use the
    -- same scoped suggestion/outbox path, without prices, quantities or bookings.
    IF coalesce(p_payload->>'semantic_protocol','')<>'1' AND length(q)<=1500 AND jsonb_array_length(media)=0 AND omni_agent_media_list(p_owner,c.id)='[]'::jsonb
      AND omni_agent_normalize(q) ~ '\m(disponible|disponibles|disponibilidad|stock|hay|queda|quedan|tenes|tienen)\M'
      AND EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN
      v_live_availability:=public.ai_omni_selected_availability(p_owner,c.id,q);
      IF v_live_availability IS NOT NULL AND public.ai_omni_availability_only(q,v_live_availability->>'producto') THEN
        v_stock_answer:=CASE WHEN v_live_availability->>'disponibilidad'='Disponible'
          THEN '¡Sí! Tenemos disponibilidad de '||left(v_live_availability->>'producto',140)||'.'
          ELSE 'Por el momento no tenemos disponibilidad inmediata de '||left(v_live_availability->>'producto',140)||'.' END;
        UPDATE omni_suggestions SET status='ready',answer=v_stock_answer,lease_until=NULL,worker_id=NULL,
          sources=jsonb_build_object('products','[]'::jsonb,'documents','[]'::jsonb,'live_availability',v_live_availability)
          WHERE id=s.id AND owner_uid=p_owner AND worker_id=p_worker;
        RETURN NULL;
      END IF;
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
    -- If generation failed on a pure local delivery query, answer with the
    -- approved live rate, not a misleading generic clarification.
    IF coalesce(p_payload->>'semantic_protocol','')<>'1' AND p_action='fail' AND length(q)<=1500 THEN
      v_delivery:=public.ai_omni_verified_local_delivery(p_owner,c.id,q);
      IF v_delivery IS NOT NULL THEN
        UPDATE omni_suggestions SET status='ready',answer=v_delivery->>'answer',lease_until=NULL,worker_id=NULL
          WHERE id=s.id AND owner_uid=p_owner AND worker_id=p_worker;
        RETURN jsonb_build_object('ok',true);
      END IF;
    END IF;
    IF p_action='complete' AND strpos(coalesce(p_payload->>'answer',''),'TARIFA_ENVIO_LOCAL_VERIFICADA')>0 THEN
      v_delivery:=public.ai_omni_verified_local_delivery(p_owner,c.id,q);
      v_answer:=btrim(p_payload->>'answer');
      IF v_delivery IS NULL OR v_answer !~ '(^|\n)TARIFA_ENVIO_LOCAL_VERIFICADA(\n|$)'
        OR (length(v_answer)-length(replace(v_answer,'TARIFA_ENVIO_LOCAL_VERIFICADA','')))<>length('TARIFA_ENVIO_LOCAL_VERIFICADA') THEN
        p_action:='fail';
      ELSE
        p_payload:=jsonb_set(p_payload,'{answer}',to_jsonb(replace(v_answer,'TARIFA_ENVIO_LOCAL_VERIFICADA',v_delivery->>'answer')));
      END IF;
    END IF;
    IF p_action = 'complete' AND length(btrim(coalesce(p_payload->>'answer',''))) BETWEEN 2 AND 1000
      AND jsonb_typeof(s.sources) = 'object'
      AND (jsonb_array_length(s.sources->'documents') > 0 OR jsonb_array_length(s.sources->'products') > 0
        OR EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_text_model IN ('codex-luna','codex-sol','codex-astra'))) THEN
      UPDATE omni_suggestions SET status = 'ready', answer = btrim(p_payload->>'answer'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
    ELSIF coalesce(p_payload->>'semantic_protocol','')<>'1' AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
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

CREATE FUNCTION public.ai_omni_semantic_finish(p_action text,p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; plan jsonb; products_json jsonb; result jsonb; st text; pid uuid; oldm omni_semantic_memory%ROWTYPE;
BEGIN
  IF p_action NOT IN ('complete','fail') OR NOT EXISTS
    (SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT * INTO s FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id AND worker_id=p_worker
    AND status='processing' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  plan:=s.sources->'semantic_plan'; products_json:=s.sources->'products';
  IF plan IS NULL AND p_action='complete' THEN RAISE EXCEPTION 'Missing semantic context'; END IF;
  result:=omni_suggestion_worker(p_action,p_owner,p_worker,p_id,coalesce(p_payload,'{}'::jsonb)||'{"semantic_protocol":1}'::jsonb);
  SELECT status INTO st FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id;
  IF st='ready' AND p_action='complete' AND plan IS NOT NULL THEN
    SELECT * INTO oldm FROM omni_semantic_memory WHERE owner_uid=p_owner AND conversation_id=s.conversation_id;
    pid:=oldm.product_id;
    IF plan->>'reference'='new' THEN pid:=NULL; END IF;
    IF coalesce((plan->>'selected')::boolean,false) AND jsonb_typeof(products_json)='array'
      AND jsonb_array_length(products_json)=1 AND (products_json->0->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      pid:=(products_json->0->>'id')::uuid;
    END IF;
    INSERT INTO omni_semantic_memory(owner_uid,conversation_id,audience,product_id,locality,version)
      VALUES(p_owner,s.conversation_id,plan->>'audience',pid,coalesce(nullif(plan->>'locality',''),oldm.locality),s.version)
      ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET audience=excluded.audience,product_id=excluded.product_id,
        locality=excluded.locality,version=excluded.version,updated_at=now()
      WHERE omni_semantic_memory.version<excluded.version;
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_omni_semantic_memory(uuid,uuid,uuid),
  public.ai_omni_verified_local_delivery(uuid,uuid,text),
  public.ai_omni_semantic_context(uuid,uuid,uuid,jsonb,jsonb),
  public.ai_omni_semantic_scope(uuid,uuid,uuid,jsonb),
  public.ai_omni_semantic_finish(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_semantic_memory(uuid,uuid,uuid),
  public.ai_omni_verified_local_delivery(uuid,uuid,text),
  public.ai_omni_semantic_context(uuid,uuid,uuid,jsonb,jsonb),
  public.ai_omni_semantic_scope(uuid,uuid,uuid,jsonb),
  public.ai_omni_semantic_finish(text,uuid,uuid,uuid,jsonb) TO service_role;
