-- Only an explicitly approved local retail shipping rate is eligible. The
-- amount is rendered by the server, never invented by the language model.
CREATE FUNCTION public.ai_omni_verified_local_delivery(p_owner uuid,p_conversation uuid,p_question text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public','pg_temp' AS $function$
DECLARE q text:=omni_agent_normalize(left(coalesce(p_question,''),1500)); actual text; latest_at timestamptz;
  r record; rate record; city text; fee text; rule_count integer:=0; previous_out text; city_confirmed boolean:=false; a text; previous_in text;
  shipping_pattern constant text:='^(a|al|ahora|ahi|bien|costo|costaria|cuanto|dale|de|del|domicilio|el|en|envio|enviar|enviarlo|enviarme|enviarmelo|es|hacen|hasta|la|las|lo|los|manda|mandan|mandar|mandarlo|mandarme|mandarmelo|mandarias|mandarlo|me|para|podes|podrias|por|favor|precio|que|sale|si|tiene|tienen|un|una|valor|y|hoy)( (a|al|ahora|ahi|bien|costo|costaria|cuanto|dale|de|del|domicilio|el|en|envio|enviar|enviarlo|enviarme|enviarmelo|es|hacen|hasta|la|las|lo|los|manda|mandan|mandar|mandarlo|mandarme|mandarmelo|mandarias|me|para|podes|podrias|por|favor|precio|que|sale|si|tiene|tienen|un|una|valor|y|hoy))*$';
  city_question constant text:='\m(localidad|ciudad|de donde sos|donde estas|sos de)\M';
BEGIN
  IF q='' OR NOT EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled)
    OR NOT EXISTS(SELECT 1 FROM omni_conversations WHERE owner_uid=p_owner AND id=p_conversation) THEN RETURN NULL; END IF;
  SELECT omni_agent_normalize(body),occurred_at INTO actual,latest_at FROM omni_messages
    WHERE owner_uid=p_owner AND conversation_id=p_conversation AND direction='incoming' AND status<>'deleted' AND body IS NOT NULL
    ORDER BY occurred_at DESC,id DESC LIMIT 1;
  IF actual IS DISTINCT FROM q OR latest_at<now()-interval '24 hours' THEN RETURN NULL; END IF;
  FOR rate IN SELECT v.content,regexp_match(v.content,
    '^Tarifa vigente autorizada por [^:]+ para ventas minoristas: el envío a domicilio dentro de ([^.$:]{2,80}) cuesta \$([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{1,8})(?:[ .(]|$)') parts
    FROM ai_teaching_assignments t JOIN ai_teaching_versions v ON (v.owner_uid,v.teaching_id,v.id)=(t.owner_uid,t.teaching_id,t.version_id)
    WHERE t.owner_uid=p_owner AND t.destination='atencion' AND NOT EXISTS(SELECT 1 FROM ai_teaching_expirations e WHERE e.owner_uid=p_owner AND e.version_id=v.id AND e.expires_at<=now())
  LOOP
    IF rate.parts IS NOT NULL THEN
      rule_count:=rule_count+1; city:=rate.parts[1]; fee:=rate.parts[2];
    END IF;
  END LOOP;
  IF rule_count<>1 OR city IS NULL OR fee IS NULL THEN RETURN NULL; END IF;
  -- A named locality accepted in response to a locality question is evidence;
  -- a neighborhood or street is not. Never treat a guessed city as confirmed.
  SELECT body INTO previous_out FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
    AND direction='outgoing' AND status<>'deleted' AND body IS NOT NULL AND occurred_at<latest_at
    ORDER BY occurred_at DESC,id DESC LIMIT 1;
  -- A repeated request after the configured generic fallback is the same
  -- turn intent, not a new topic. Recover the immediately preceding useful reply.
  IF EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_fallback=previous_out) THEN
    SELECT omni_agent_normalize(body) INTO previous_in FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
      AND direction='incoming' AND status<>'deleted' AND body IS NOT NULL AND occurred_at<latest_at
      ORDER BY occurred_at DESC,id DESC LIMIT 1;
    IF previous_in=q THEN
      SELECT m.body INTO previous_out FROM omni_messages m JOIN omni_settings cfg ON cfg.owner_uid=m.owner_uid
        WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='outgoing' AND m.status<>'deleted'
          AND m.body IS NOT NULL AND m.body IS DISTINCT FROM cfg.agent_fallback
          AND m.occurred_at<latest_at AND m.occurred_at>=latest_at-interval '24 hours'
        ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
    END IF;
  END IF;
  IF q=omni_agent_normalize(city) AND previous_out LIKE '%?%' AND omni_agent_normalize(previous_out)~city_question
    AND omni_agent_normalize(previous_out)~'\m(envio|entrega|mandar|domicilio)\M' THEN
    city_confirmed:=true;
  ELSE
    IF q !~ shipping_pattern OR q !~ '\m(envio|domicilio|enviar|enviarlo|enviarme|enviarmelo|manda|mandan|mandar|mandarlo|mandarme|mandarmelo|mandarias)\M' THEN RETURN NULL; END IF;
    -- Bare "mandar" can mean a picture. Require a delivery cue from the
    -- preceding exchange unless the customer explicitly said envío/domicilio.
    IF q !~ '\m(envio|domicilio)\M' AND (coalesce(omni_agent_normalize(previous_out),'') !~ '\m(envio|entrega|direccion|domicilio|retiro)\M'
      OR coalesce(omni_agent_normalize(previous_out),'') ~ '\m(foto|fotos|imagen|imagenes)\M') THEN RETURN NULL; END IF;
    FOR r IN SELECT body,occurred_at FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
      AND direction='incoming' AND status<>'deleted' AND body IS NOT NULL AND occurred_at<latest_at AND occurred_at>=latest_at-interval '24 hours'
      ORDER BY occurred_at DESC,id DESC LIMIT 24 LOOP
      a:=omni_agent_normalize(r.body);
      IF a ~ '\m(mayorista|mayoristas|revendedor|revendedores|por mayor)\M' THEN RETURN NULL; END IF;
      SELECT body INTO previous_out FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
        AND direction='outgoing' AND status<>'deleted' AND body IS NOT NULL AND occurred_at<r.occurred_at AND occurred_at>=r.occurred_at-interval '15 minutes'
        ORDER BY occurred_at DESC,id DESC LIMIT 1;
      IF previous_out LIKE '%?%' AND omni_agent_normalize(previous_out)~city_question
        AND omni_agent_normalize(previous_out)!~'\m(barrio|calle|altura)\M' THEN
        city_confirmed:=a=omni_agent_normalize(city) OR a='soy de '||omni_agent_normalize(city) OR a='estoy en '||omni_agent_normalize(city);
        EXIT;
      ELSIF a ~ '^(soy de |estoy en |vivo en )' THEN
        city_confirmed:=a IN ('soy de '||omni_agent_normalize(city),'estoy en '||omni_agent_normalize(city),'vivo en '||omni_agent_normalize(city));
        EXIT;
      END IF;
    END LOOP;
  END IF;
  IF NOT city_confirmed THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('localidad',city,'importe',fee,'answer','El envío dentro de '||city||' cuesta $'||fee||'.');
END $function$;
REVOKE ALL ON FUNCTION public.ai_omni_verified_local_delivery(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_verified_local_delivery(uuid,uuid,text) TO service_role;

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
    -- Verified availability-only requests do not need model inference. Use the
    -- same scoped suggestion/outbox path, without prices, quantities or bookings.
    IF jsonb_array_length(media)=0 AND omni_agent_media_list(p_owner,c.id)='[]'::jsonb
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
    IF p_action='fail' THEN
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
$function$
;
CREATE OR REPLACE FUNCTION public.omni_suggestion_context_v2(p_owner uuid, p_worker uuid, p_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_result jsonb; v_question text; v_photos jsonb; v_state jsonb; v_focus jsonb; v_conversation uuid; v_delivery jsonb; v_rules jsonb;
BEGIN
  v_result:=omni_suggestion_context_before_budget_notice(p_owner,p_worker,p_id,p_payload);
  v_question:=coalesce(nullif(p_payload->>'original_question',''),p_payload->>'question','');
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'task_state')='object'
    AND lower(v_question) ~ '(hasta|presupuesto de|presupuesto|menos de|m[aá]ximo) *[$]? *[0-9]' THEN
    v_result:=jsonb_set(v_result,'{task_state}',(v_result->'task_state')-'search_notice',false);
  END IF;
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'products')='array'
    AND public.omni_agent_should_share_images(v_question)
    AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_share_images AND agent_full_stock) THEN
    SELECT coalesce(jsonb_agg(e->>'name'),'[]'::jsonb) INTO v_photos
    FROM jsonb_array_elements(v_result->'products') e
    WHERE CASE WHEN (e->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND jsonb_typeof(e->'price')='number'
      THEN public.omni_agent_photo(p_owner,(e->>'id')::uuid,(e->>'price')::numeric) IS NOT NULL ELSE false END;
    IF jsonb_array_length(v_photos)>0 THEN
      v_state:=CASE WHEN jsonb_typeof(v_result->'task_state')='object' THEN v_result->'task_state' ELSE '{}'::jsonb END;
      v_result:=jsonb_set(v_result,'{task_state}',v_state||jsonb_build_object(
        'foto_catalogo_disponible',v_photos,
        'entrega_fotos','Hay fotos verificadas para estas opciones. No digas que no hay fotos. Ante un pedido de fotos y precios, respondé con las opciones pertinentes y sus referencias de catálogo; el sistema evalúa y adjunta las fotos por separado. No afirmes que ya fueron enviadas.'),true);
    END IF;
  END IF;
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'products')='array'
    AND jsonb_array_length(v_result->'products')=0
    AND EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN
    SELECT conversation_id INTO v_conversation FROM omni_suggestions WHERE id=p_id AND owner_uid=p_owner
      AND worker_id=p_worker AND status='processing' AND lease_until>now();
    IF v_conversation IS NOT NULL THEN
      v_focus:=public.ai_omni_selected_availability(p_owner,v_conversation,v_question);
      IF v_focus IS NOT NULL THEN
        v_state:=CASE WHEN jsonb_typeof(v_result->'task_state')='object' THEN v_result->'task_state' ELSE '{}'::jsonb END;
        v_result:=jsonb_set(v_result,'{task_state}',v_state||jsonb_build_object(
          'disponibilidad_actual_verificada',v_focus,
          'uso_disponibilidad','Dato del inventario consultado en este turno: usalo al responder por la disponibilidad del producto seleccionado. No es una reserva ni confirma horarios, dirección, modalidad de retiro o pedidos.'),true);
      END IF;
    END IF;
  END IF;
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'rules')='array' THEN
    SELECT conversation_id INTO v_conversation FROM omni_suggestions WHERE id=p_id AND owner_uid=p_owner
      AND worker_id=p_worker AND status='processing' AND lease_until>now();
    IF v_conversation IS NOT NULL THEN
      v_delivery:=public.ai_omni_verified_local_delivery(p_owner,v_conversation,v_question);
      IF v_delivery IS NOT NULL THEN
        -- The catalog price validator deliberately rejects naked amounts. Mask
        -- the approved shipping rate only in this turn and render it after validation.
        SELECT coalesce(jsonb_agg(CASE WHEN value #>> '{}' LIKE 'Tarifa vigente autorizada por % para ventas minoristas: el envío a domicilio dentro de %'
          THEN to_jsonb('El costo del envío local está verificado. Para informarlo, escribí TARIFA_ENVIO_LOCAL_VERIFICADA como una línea sola, sin moneda ni monto. Conservá el contexto previo y no pidas de nuevo la dirección si ya la tenés.'::text)
          ELSE value END ORDER BY n),'[]'::jsonb) INTO v_rules
        FROM jsonb_array_elements(v_result->'rules') WITH ORDINALITY AS rules(value,n);
        v_result:=jsonb_set(v_result,'{rules}',v_rules,false);
        v_state:=CASE WHEN jsonb_typeof(v_result->'task_state')='object' THEN v_result->'task_state' ELSE '{}'::jsonb END;
        v_result:=jsonb_set(v_result,'{task_state}',v_state||jsonb_build_object('localidad_envio_confirmada',v_delivery->>'localidad',
          'tarifa_envio','TARIFA_ENVIO_LOCAL_VERIFICADA'),true);
      END IF;
    END IF;
  END IF;
  RETURN v_result;
END $function$
;
