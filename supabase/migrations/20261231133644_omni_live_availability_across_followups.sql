CREATE FUNCTION public.ai_omni_availability_only(p_text text,p_name text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public','pg_temp' AS $function$
DECLARE q text:=omni_agent_normalize(coalesce(p_text,'')); pname text:=omni_agent_normalize(coalesce(p_name,''));
BEGIN
  IF pname<>'' THEN q:=btrim(replace(' '||q||' ',' '||pname||' ',' ')); END IF;
  RETURN q ~ '\m(disponible|disponibles|disponibilidad|stock|hay|queda|quedan|tenes|tienen)\M'
    AND q ~ '^(a|ahi|ahora|al|algo|aun|bien|bueno|che|confirmar|confirmame|confirmas|consultar|consultame|de|del|disponibilidad|disponible|disponibles|el|ella|ellos|en|es|esa|esas|ese|eso|esos|esta|estan|estas|este|esto|estos|fijar|fijarme|fijarte|fijate|final|gracias|hay|hola|hoy|la|las|lo|los|me|mira|mirar|no|ok|pero|podes|podrias|por|favor|queda|quedan|que|saber|si|sigue|siguen|stock|te|tene|tenes|tienen|tiene|todavia|un|una|vos|ya|y|ver|verificar)( (a|ahi|ahora|al|algo|aun|bien|bueno|che|confirmar|confirmame|confirmas|consultar|consultame|de|del|disponibilidad|disponible|disponibles|el|ella|ellos|en|es|esa|esas|ese|eso|esos|esta|estan|estas|este|esto|estos|fijar|fijarme|fijarte|fijate|final|gracias|hay|hola|hoy|la|las|lo|los|me|mira|mirar|no|ok|pero|podes|podrias|por|favor|queda|quedan|que|saber|si|sigue|siguen|stock|te|tene|tenes|tienen|tiene|todavia|un|una|vos|ya|y|ver|verificar))*$'
    AND q !~ '\m(no|otra|otro)\M';
END $function$;
REVOKE ALL ON FUNCTION public.ai_omni_availability_only(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_availability_only(text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.ai_omni_selected_availability(p_owner uuid,p_conversation uuid,p_question text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public','pg_temp' AS $function$
DECLARE q text:=omni_agent_normalize(left(coalesce(p_question,''),1500)); latest_in timestamptz; latest_text text; r record; focus text; matches jsonb; last_out text;
  pickup_pattern constant text:='\m(retirar|retirarlo|retirarla|retirarlos|retirarlas|retiro|buscarlo|buscarla|pasar|paso|recoger|recogida)\M';
BEGIN
  IF q='' OR NOT EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock)
    OR NOT EXISTS(SELECT 1 FROM omni_conversations WHERE owner_uid=p_owner AND id=p_conversation) THEN RETURN NULL; END IF;
  SELECT occurred_at,omni_agent_normalize(body) INTO latest_in,latest_text FROM omni_messages
    WHERE owner_uid=p_owner AND conversation_id=p_conversation AND direction='incoming' AND status<>'deleted' AND body IS NOT NULL
    ORDER BY occurred_at DESC,id DESC LIMIT 1;
  IF latest_text IS DISTINCT FROM q OR latest_in<now()-interval '24 hours' THEN RETURN NULL; END IF;
  -- Follow only a bounded, contiguous chain of customer messages. A different
  -- topic or multiple matching products invalidates the reference immediately.
  FOR r IN SELECT omni_agent_normalize(body) AS normalized,occurred_at FROM omni_messages
    WHERE owner_uid=p_owner AND conversation_id=p_conversation AND direction='incoming' AND status<>'deleted' AND body IS NOT NULL
      AND occurred_at>=latest_in-interval '24 hours' AND occurred_at<=latest_in
    ORDER BY occurred_at DESC,id DESC LIMIT 12 LOOP
    focus:=r.normalized;
    SELECT jsonb_agg(jsonb_build_object('producto',name,'disponibilidad',
      CASE WHEN stock>0 THEN 'Disponible' ELSE 'Sin disponibilidad inmediata' END)) INTO matches FROM (
      SELECT p.name,p.stock FROM products p CROSS JOIN LATERAL (SELECT omni_agent_normalize(p.name) normalized) n
      WHERE p.user_id=p_owner AND NOT coalesce(p.catalog_only,false) AND length(n.normalized)>=4
        AND position(' '||n.normalized||' ' in ' '||focus||' ')>0
        AND (n.normalized LIKE '% %' OR n.normalized=focus)
      ORDER BY p.id LIMIT 2
    ) matched;
    IF coalesce(jsonb_array_length(matches),0)>1 THEN RETURN NULL; END IF;
    IF coalesce(jsonb_array_length(matches),0)=1 THEN
      IF focus ~ '\m(no|olvida|olvidate|cancelar|cancela|otro|otra)\M' THEN RETURN NULL; END IF;
      RETURN matches->0;
    END IF;
    IF public.ai_omni_availability_only(focus) THEN CONTINUE; END IF;
    IF focus ~ pickup_pattern AND focus ~ '^(a|al|antes|bien|buscarlo|buscarla|dale|de|el|en|es|la|las|lo|local|los|mañana|manana|me|para|pasar|paso|por|puedo|puede|podria|podrias|recoger|recogida|retirar|retirarlo|retirarla|retirarlos|retirarlas|retiro|si|te|un|una|hoy|ahora|ir|voy|y)( (a|al|antes|bien|buscarlo|buscarla|dale|de|el|en|es|la|las|lo|local|los|mañana|manana|me|para|pasar|paso|por|puedo|puede|podria|podrias|recoger|recogida|retirar|retirarlo|retirarla|retirarlos|retirarlas|retiro|si|te|un|una|hoy|ahora|ir|voy|y))*$' THEN CONTINUE; END IF;
    IF focus ~ '^[a-z]+( [a-z]+){0,4}$' THEN
      SELECT omni_agent_normalize(body) INTO last_out FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
        AND direction='outgoing' AND status<>'deleted' AND body IS NOT NULL
        AND occurred_at<r.occurred_at AND occurred_at>=r.occurred_at-interval '15 minutes'
        ORDER BY occurred_at DESC,id DESC LIMIT 1;
      IF last_out ~ '\m(localidad|ciudad|zona|donde estas|de donde sos)\M' THEN CONTINUE; END IF;
    END IF;
    RETURN NULL;
  END LOOP;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text, p_owner uuid, p_worker uuid, p_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; media jsonb := '[]'; v_sources jsonb := '[]'; v_products jsonb := '[]'; v_live_availability jsonb; v_stock_answer text;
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
