-- Ground delivery quotes and product options independently within the same turn.
CREATE OR REPLACE FUNCTION public.ai_omni_delivery_cost_question(p_question text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM regexp_split_to_table(coalesce(p_question,''), E'\n') line
    WHERE omni_agent_normalize(line) ~ '\m(cuanto|que|cual|precio|costo|coste|tarifa|valor|sale|cuesta|vale)\M'
      AND omni_agent_normalize(line) ~ '\m(envio|enviar|entrega|domicilio|mandan|mandar)\M'
  )
$$;

CREATE OR REPLACE FUNCTION public.ai_omni_product_name_matches(p_name text,p_query text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT coalesce(nullif(omni_agent_normalize(p_query),'') IS NOT NULL AND (
    strpos(' '||omni_agent_normalize(p_name)||' ',' '||omni_agent_normalize(p_query)||' ')>0 OR
    (length(omni_agent_normalize(p_query))>=5 AND right(omni_agent_normalize(p_query),2)='es'
      AND strpos(' '||omni_agent_normalize(p_name)||' ',' '||left(omni_agent_normalize(p_query),-2)||' ')>0) OR
    (length(omni_agent_normalize(p_query))>=4 AND right(omni_agent_normalize(p_query),1)='s'
      AND strpos(' '||omni_agent_normalize(p_name)||' ',' '||left(omni_agent_normalize(p_query),-1)||' ')>0)
  ),false)
$$;

CREATE OR REPLACE FUNCTION public.ai_omni_customer_product_evidence(p_owner uuid,p_conversation uuid,p_quote text,p_query text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(nullif(omni_agent_normalize(p_quote),'') IS NOT NULL AND
    (strpos(' '||omni_agent_normalize(p_query)||' ',' '||omni_agent_normalize(p_quote)||' ')>0 OR
     strpos(' '||omni_agent_normalize(p_quote)||' ',' '||omni_agent_normalize(p_query)||' ')>0)
    AND EXISTS(SELECT 1 FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation
      AND m.direction='incoming' AND m.status<>'deleted' AND m.occurred_at>=now()-interval '24 hours'
      AND strpos(' '||omni_agent_normalize(m.body)||' ',' '||omni_agent_normalize(p_quote)||' ')>0),false)
$$;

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
  IF plan IS NULL OR plan->>'audience' IS DISTINCT FROM 'retail'
    OR (plan->>'intent' IS DISTINCT FROM 'delivery' AND
      NOT (plan->>'intent'='product' AND public.ai_omni_delivery_cost_question(p_question)))
    THEN RETURN NULL; END IF;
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

CREATE OR REPLACE FUNCTION public.ai_omni_semantic_context(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb,p_plan jsonb)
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
  -- Product names from retrieval or from the merchant's earlier suggestions
  -- are not proof of what the customer selected.
  focus:=nullif(btrim(plan->>'productQuery'),'');
  IF focus IS NOT NULL AND NOT public.ai_omni_customer_product_evidence(p_owner,c.id,p_plan->>'productQuote',focus) THEN
    plan:=plan||jsonb_build_object('productQuery','','reference','none','selected',false);
    focus:=NULL;
  END IF;
  IF plan->>'reference'='keep' AND m.product_id IS NOT NULL THEN
    SELECT id,name INTO focus_id,nm FROM products WHERE user_id=p_owner AND id=m.product_id;
    IF FOUND AND (focus IS NULL OR public.ai_omni_product_name_matches(nm,focus)) THEN
      focus:=nm;
    ELSE
      focus_id:=NULL; nm:=NULL;
      plan:=plan||jsonb_build_object('reference',CASE WHEN focus IS NULL THEN 'none' ELSE 'new' END,
        'selected',false,'clearProductMemory',true);
    END IF;
  END IF;
  -- A model's retrieval query may contain a location absent from the customer
  -- messages. Use the validated context for lexical retrieval and stored state.
  plan:=jsonb_set(plan,'{retrievalQuery}',to_jsonb(left(concat_ws(' ',q,focus,city),300)));
  payload:=p_payload||jsonb_build_object('question',left(concat_ws(' ',q,focus,city),1500),
    'original_question',CASE WHEN focus IS NULL THEN q ELSE 'quiero ver '||focus END);
  result:=omni_suggestion_context_v2(p_owner,p_worker,p_id,payload);
  IF result IS NULL THEN RETURN NULL; END IF;
  SELECT sources INTO src FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id;
  -- Retrieve more candidates only from published, indexed attention grants.
  IF jsonb_typeof(p_payload->'embedding')='array' THEN v_embedding:=(p_payload->'embedding')::text::extensions.vector; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('document_id',x.document_id,'version_id',x.version_id,
    'title',x.title,'section_path',x.section_path,'content',left(x.content,1200)) ORDER BY x.score DESC),'[]'::jsonb)
    INTO docs FROM (
      SELECT k.* FROM knowledge_match_chunks(p_owner,v_embedding,left(concat_ws(' ',q,focus,city),1500),20,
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

CREATE OR REPLACE FUNCTION public.ai_omni_grounded_turn_reply(p_owner uuid,p_worker uuid,p_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; plan jsonb; q text; quote jsonb; x record; line text; lines text:=''; answer text; price_text text; n integer:=0;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL) THEN RETURN NULL; END IF;
  SELECT o.* INTO s FROM omni_suggestions o JOIN omni_conversations c ON c.id=o.conversation_id AND c.owner_uid=o.owner_uid
    WHERE o.id=p_id AND o.owner_uid=p_owner AND o.worker_id=p_worker AND o.status='processing'
      AND o.lease_until>now() AND c.control='suggest' AND c.version=o.version;
  IF NOT FOUND THEN RETURN NULL; END IF;
  plan:=s.sources->'semantic_plan'; q:=ai_omni_pending_question(p_owner,s.conversation_id);
  IF plan IS NULL OR plan->>'audience' IS DISTINCT FROM 'retail' OR NOT ai_omni_delivery_cost_question(q) THEN RETURN NULL; END IF;
  quote:=ai_omni_verified_local_delivery(p_owner,s.conversation_id,q);
  IF quote IS NULL THEN RETURN NULL; END IF;
  IF plan->>'intent'='delivery' AND plan->>'reference' IS DISTINCT FROM 'new' THEN
    RETURN quote->>'answer';
  END IF;
  IF plan->>'intent' IS DISTINCT FROM 'product' OR plan->>'reference' IS DISTINCT FROM 'new'
    OR coalesce((plan->>'selected')::boolean,false) OR nullif(plan->>'productQuery','') IS NULL THEN RETURN NULL; END IF;
  FOR x IN
    SELECT p.name,p.sale_price, item.value AS snapshot FROM jsonb_array_elements(coalesce(s.sources->'products','[]'::jsonb)) WITH ORDINALITY item(value,ord)
    JOIN products p ON p.id::text=item.value->>'id' AND p.user_id=p_owner
    WHERE item.value->>'availability'='in_stock' AND p.stock>0 AND ai_omni_product_name_matches(p.name,plan->>'productQuery')
    ORDER BY item.ord LIMIT 8
  LOOP
    IF length(x.name)>100 OR x.name ~ '[[:cntrl:]]' OR strpos(x.name,'[[')>0 OR strpos(x.name,']]')>0 THEN CONTINUE; END IF;
    price_text:=NULL;
    IF jsonb_typeof(x.snapshot->'price')='number' AND x.sale_price IS NOT NULL AND x.sale_price>=0 AND x.sale_price<1000000000 THEN
      price_text:=regexp_replace(replace(replace(replace(to_char(x.sale_price,'FM999,999,999,990.00'),',','~'),'.',','),'~','.'),',00$','');
    END IF;
    line:=E'\n• '||x.name||CASE WHEN price_text IS NOT NULL THEN ' · $'||price_text ELSE '' END;
    IF length(lines||line)>790 THEN EXIT; END IF;
    lines:=lines||line; n:=n+1;
  END LOOP;
  IF n=0 THEN RETURN NULL; END IF;
  answer:=(quote->>'answer')||E'\n\nTambién tenemos estas opciones disponibles:'||lines;
  IF length(answer)>1000 THEN RETURN NULL; END IF;
  RETURN answer;
END $$;

CREATE OR REPLACE FUNCTION public.ai_omni_semantic_finish(p_action text,p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; plan jsonb; products_json jsonb; result jsonb; st text; pid uuid; oldm omni_semantic_memory%ROWTYPE; grounded text;
BEGIN
  IF p_action NOT IN ('complete','fail') OR NOT EXISTS
    (SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT * INTO s FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id AND worker_id=p_worker
    AND status='processing' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  plan:=s.sources->'semantic_plan'; products_json:=s.sources->'products';
  IF plan IS NULL AND p_action='complete' THEN RAISE EXCEPTION 'Missing semantic context'; END IF;
  -- Compose verified parts of a multi-message turn even if generation or
  -- source classification fails. The helper checks the current lease and version.
  grounded:=public.ai_omni_grounded_turn_reply(p_owner,p_worker,p_id);
  IF grounded IS NOT NULL THEN
    p_action:='complete';
    p_payload:=coalesce(p_payload,'{}'::jsonb)||jsonb_build_object('answer',grounded);
  END IF;
  result:=omni_suggestion_worker(p_action,p_owner,p_worker,p_id,coalesce(p_payload,'{}'::jsonb)||'{"semantic_protocol":1}'::jsonb);
  SELECT status INTO st FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id;
  IF st='ready' AND p_action='complete' AND plan IS NOT NULL THEN
    SELECT * INTO oldm FROM omni_semantic_memory WHERE owner_uid=p_owner AND conversation_id=s.conversation_id;
    pid:=oldm.product_id;
    IF plan->>'reference'='new' OR coalesce((plan->>'clearProductMemory')::boolean,false) THEN pid:=NULL; END IF;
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

REVOKE ALL ON FUNCTION public.ai_omni_delivery_cost_question(text), public.ai_omni_product_name_matches(text,text),
  public.ai_omni_customer_product_evidence(uuid,uuid,text,text), public.ai_omni_grounded_turn_reply(uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_delivery_cost_question(text), public.ai_omni_product_name_matches(text,text),
  public.ai_omni_customer_product_evidence(uuid,uuid,text,text), public.ai_omni_grounded_turn_reply(uuid,uuid,uuid) TO service_role;

