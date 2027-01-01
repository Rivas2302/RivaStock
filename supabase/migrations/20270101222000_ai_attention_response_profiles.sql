BEGIN;
-- Business-owned response preferences. Security, tenant boundaries and verified
-- commercial facts remain enforced independently of response style.
CREATE TABLE public.ai_attention_response_profiles (
  owner_uid uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('offer','list','personalized')),
  instructions text NOT NULL DEFAULT '' CHECK (length(instructions)<=4000),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
ALTER TABLE public.ai_attention_response_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_attention_response_profiles FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.ai_attention_response_profiles TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_attention_response_profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE OR REPLACE FUNCTION public.ai_omni_response_profile(p_owner uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce((SELECT jsonb_build_object('mode',mode,'instructions',instructions,'revision',revision)
    FROM ai_attention_response_profiles WHERE owner_uid=p_owner),
    '{"mode":"personalized","instructions":"","revision":0}'::jsonb)
$$;
REVOKE ALL ON FUNCTION public.ai_omni_response_profile(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_response_profile(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.ai_attention_response_profile_manage(
  p_action text,p_mode text DEFAULT NULL,p_instructions text DEFAULT NULL,p_expected_revision bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); current_revision bigint;
BEGIN
  IF own IS NULL OR auth.uid() IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='get' THEN RETURN ai_omni_response_profile(own); END IF;
  IF p_action IS DISTINCT FROM 'save' OR p_mode IS NULL OR p_mode NOT IN ('offer','list','personalized')
    OR length(coalesce(p_instructions,''))>4000 THEN RAISE EXCEPTION 'Configuración inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  SELECT revision INTO current_revision FROM ai_attention_response_profiles WHERE owner_uid=own FOR UPDATE;
  current_revision:=coalesce(current_revision,0);
  IF p_expected_revision IS DISTINCT FROM current_revision THEN RAISE EXCEPTION 'La configuración cambió. Recargá antes de guardar.'; END IF;
  INSERT INTO ai_attention_response_profiles(owner_uid,mode,instructions,revision,updated_by)
    VALUES(own,p_mode,btrim(coalesce(p_instructions,'')),1,auth.uid())
    ON CONFLICT(owner_uid) DO UPDATE SET mode=EXCLUDED.mode,instructions=EXCLUDED.instructions,
      revision=current_revision+1,updated_at=now(),updated_by=auth.uid();
  -- Results based on earlier preferences are no longer valid evidence.
  UPDATE ai_teaching_simulations SET status='cancelled',worker_id=NULL,lease_until=NULL,
    error_code='sources_changed',updated_at=now() WHERE owner_uid=own AND status IN ('queued','processing','completed');
  UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
    WHERE owner_uid=own AND status IN ('pending','processing','ready');
  UPDATE omni_outbox SET status='cancelled',error_code='response_profile_changed'
    WHERE owner_uid=own AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  RETURN ai_omni_response_profile(own);
END $$;
REVOKE ALL ON FUNCTION public.ai_attention_response_profile_manage(text,text,text,bigint) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_attention_response_profile_manage(text,text,text,bigint) TO authenticated;

-- Manual edits create an approved revision through the existing teaching
-- workflow. Destination assignments and the previous expiration are preserved.
CREATE OR REPLACE FUNCTION public.ai_teaching_edit_active(p_version uuid,p_expected text,p_content text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); old_text text; old_image uuid; new_id uuid; expiry timestamptz;
BEGIN
  IF own IS NULL OR auth.uid() IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF length(btrim(coalesce(p_content,''))) NOT BETWEEN 2 AND 1200 THEN RAISE EXCEPTION 'Enseñanza inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  PERFORM ai_teaching_expire(own);
  SELECT proposal,image_job_id INTO old_text,old_image FROM omni_agent_training_turns
    WHERE owner_uid=own AND id=p_version AND status='approved' FOR UPDATE;
  IF NOT FOUND OR old_text IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'La enseñanza cambió. Recargá antes de editar.'; END IF;
  IF btrim(p_content)=old_text THEN RETURN omni_training_manage('list'); END IF;
  SELECT expires_at INTO expiry FROM ai_teaching_expirations WHERE owner_uid=own AND version_id=p_version;
  INSERT INTO omni_agent_training_turns(owner_uid,instruction,proposal,reply,status,replaces_id,image_job_id)
    VALUES(own,'Edición manual de enseñanza',btrim(p_content),'Versión editada por el administrador.','proposed',p_version,old_image)
    RETURNING id INTO new_id;
  PERFORM omni_training_manage('approve',NULL,new_id);
  IF expiry IS NOT NULL AND expiry>now() THEN
    INSERT INTO ai_teaching_expirations(owner_uid,version_id,expires_at,approved_by)
      VALUES(own,new_id,expiry,auth.uid()) ON CONFLICT(owner_uid,version_id) DO NOTHING;
  END IF;
  RETURN omni_training_manage('list');
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_edit_active(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_edit_active(uuid,text,text) TO authenticated;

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
  state:=state||jsonb_build_object('response_profile',public.ai_omni_response_profile(p_owner));
  RETURN result||jsonb_build_object('sources',docs,'rules',rules,'task_state',state,'semantic_plan',plan);
END $$;

CREATE OR REPLACE FUNCTION public.ai_omni_grounded_turn_reply(p_owner uuid, p_worker uuid, p_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; plan jsonb; q text; quote jsonb; x record; line text; lines text:=''; answer text; price_text text; n integer:=0; photos jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL) THEN RETURN NULL; END IF;
  SELECT o.* INTO s FROM omni_suggestions o JOIN omni_conversations c ON c.id=o.conversation_id AND c.owner_uid=o.owner_uid
    WHERE o.id=p_id AND o.owner_uid=p_owner AND o.worker_id=p_worker AND o.status='processing'
      AND o.lease_until>now() AND c.control='suggest' AND c.version=o.version;
  IF NOT FOUND THEN RETURN NULL; END IF;
  plan:=s.sources->'semantic_plan'; q:=ai_omni_pending_question(p_owner,s.conversation_id);
  IF plan IS NULL OR plan->>'audience' IS DISTINCT FROM 'retail' THEN RETURN NULL; END IF;
  IF plan->>'intent'='photo' THEN
    photos:=CASE WHEN coalesce(s.sources->>'photo_confirmed','false')='true' THEN ai_omni_verified_photo_products(p_owner,s.sources->'products') ELSE ai_omni_matching_photo_products(p_owner,s.sources->'products',plan->>'productQuery') END;
    IF jsonb_array_length(photos)>0 AND (NOT coalesce((plan->>'selected')::boolean,false) OR jsonb_array_length(photos)=1) THEN
      RETURN '¡Sí! Te paso las fotos con sus precios.';
    END IF;
    RETURN NULL;
  END IF;
  IF ai_omni_response_profile(p_owner)->>'mode'='personalized' THEN RETURN NULL; END IF;
  IF ai_omni_delivery_cost_question(q) THEN quote:=ai_omni_verified_local_delivery(p_owner,s.conversation_id,q); END IF;
  IF plan->>'intent'='delivery' AND plan->>'reference' IS DISTINCT FROM 'new' AND quote IS NOT NULL THEN
    RETURN quote->>'answer';
  END IF;
  IF plan->>'intent' IS DISTINCT FROM 'product' OR plan->>'reference' IS DISTINCT FROM 'new'
    OR coalesce((plan->>'selected')::boolean,false) OR nullif(plan->>'productQuery','') IS NULL THEN RETURN NULL; END IF;
  photos:=ai_omni_matching_photo_products(p_owner,s.sources->'products',plan->>'productQuery');
  IF ai_omni_response_profile(p_owner)->>'mode'='offer' AND jsonb_array_length(photos)>0 AND NOT (
    omni_agent_normalize(q) ~ '\m(precio|precios|cuanto|cuanta|cuestan|cuesta|sale|salen|vale|valen|foto|fotos|imagen|imagenes)\M'
    AND EXISTS (SELECT 1 FROM regexp_split_to_table(coalesce(q,''),E'\n') l
      WHERE omni_agent_normalize(l) ~ '\m(precio|precios|cuanto|cuestan|cuesta|sale|salen|vale|valen|foto|fotos|imagen|imagenes)\M'
        AND omni_agent_normalize(l) !~ '\m(envio|enviar|entrega|domicilio)\M')
  ) THEN
    RETURN CASE WHEN quote IS NULL THEN '' ELSE (quote->>'answer')||E'\n\n' END
      ||'¿Querés que te pase fotos y precios de las opciones disponibles?';
  END IF;
  IF quote IS NULL THEN RETURN NULL; END IF;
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
END $function$;

CREATE OR REPLACE FUNCTION public.ai_omni_semantic_finish(p_action text, p_owner uuid, p_worker uuid, p_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; plan jsonb; products_json jsonb; result jsonb; st text; pid uuid; oldm omni_semantic_memory%ROWTYPE; grounded text; offered jsonb; photo_products jsonb;
BEGIN
  IF p_action NOT IN ('complete','fail') OR NOT EXISTS
    (SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT * INTO s FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id AND worker_id=p_worker
    AND status='processing' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  plan:=s.sources->'semantic_plan'; products_json:=s.sources->'products';
  -- Resolve a short acceptance against the exact offer that was delivered.
  offered:=public.ai_omni_accepted_photo_offer(p_owner,s.conversation_id);
  IF offered IS NOT NULL AND EXISTS(SELECT 1 FROM omni_conversations c WHERE c.id=s.conversation_id
      AND c.owner_uid=p_owner AND c.control='suggest' AND c.version=s.version) THEN
    plan:=jsonb_build_object('intent','photo','audience','retail','reference','keep','selected',false,
      'productQuery',coalesce(plan->>'productQuery',''),'locality',coalesce(plan->>'locality',''));
    products_json:=offered;
    UPDATE omni_suggestions SET sources=coalesce(sources,'{}'::jsonb)||jsonb_build_object(
      'semantic_plan',plan,'products',offered,'photo_confirmed',true,'documents',coalesce(sources->'documents','[]'::jsonb))
      WHERE id=p_id AND owner_uid=p_owner;
  END IF;
  IF ai_omni_response_profile(p_owner)->>'mode' IN ('personalized','list')
    AND coalesce(plan->>'intent','')<>'photo' AND offered IS NULL THEN
    UPDATE omni_suggestions SET sources=coalesce(sources,'{}'::jsonb)||'{"suppress_automatic_photos":true}'::jsonb
      WHERE id=p_id AND owner_uid=p_owner;
  END IF;
  IF plan IS NULL AND p_action='complete' THEN RAISE EXCEPTION 'Missing semantic context'; END IF;
  -- Compose verified parts of a multi-message turn even if generation or
  -- source classification fails. The helper checks the current lease and version.
  grounded:=public.ai_omni_grounded_turn_reply(p_owner,p_worker,p_id);
  IF grounded IS NOT NULL THEN
    IF right(grounded,length('¿Querés que te pase fotos y precios de las opciones disponibles?'))='¿Querés que te pase fotos y precios de las opciones disponibles?' THEN
      photo_products:=ai_omni_matching_photo_products(p_owner,products_json,plan->>'productQuery');
      UPDATE omni_suggestions SET sources=coalesce(sources,'{}'::jsonb)||jsonb_build_object(
        'photo_offer_pending',true,'photo_offer_products',photo_products) WHERE id=p_id AND owner_uid=p_owner;
    ELSIF grounded='¡Sí! Te paso las fotos con sus precios.' THEN
      photo_products:=ai_omni_matching_photo_products(p_owner,products_json,plan->>'productQuery');
      IF offered IS NOT NULL THEN photo_products:=offered; END IF;
      UPDATE omni_suggestions SET sources=coalesce(sources,'{}'::jsonb)||jsonb_build_object(
        'photo_confirmed',true,'products',photo_products) WHERE id=p_id AND owner_uid=p_owner;
      products_json:=photo_products;
    END IF;
    -- Preserve the model's wording for a verified photo request in personalized mode.
    IF ai_omni_response_profile(p_owner)->>'mode'='personalized' AND p_action='complete'
      AND grounded='¡Sí! Te paso las fotos con sus precios.' AND length(btrim(coalesce(p_payload->>'answer',''))) BETWEEN 2 AND 1000 THEN
      grounded:=p_payload->>'answer';
    END IF;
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
END $function$;

CREATE OR REPLACE FUNCTION public.omni_auto_prepare(p_owner uuid)
 RETURNS TABLE(outbox_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE candidate record; s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; p jsonb; n integer; pid uuid; price numeric; photo text; caption text; codex boolean; photo_target uuid; verified_photos integer;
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
      AND cv.control='suggest' AND cv.version=x.version
      AND NOT EXISTS (SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.request_key=x.id)
    ORDER BY x.created_at DESC LIMIT 10 FOR UPDATE OF cv SKIP LOCKED
  LOOP
    SELECT * INTO c FROM omni_conversations WHERE id=candidate.conversation_id AND owner_uid=p_owner;
    SELECT * INTO s FROM omni_suggestions WHERE id=candidate.suggestion_id AND owner_uid=p_owner;
    IF c.control='suggest' AND c.version=s.version AND s.status='ready'
      AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND auto_reply_enabled AND suggestions_enabled
        AND s.created_at >= auto_reply_since)
      AND EXISTS (SELECT 1 FROM omni_messages WHERE conversation_id=c.id AND direction='incoming'
        AND status <> 'deleted' AND occurred_at > now()-interval '24 hours')
    THEN
      SELECT agent_text_model IN ('codex-luna','codex-sol','codex-astra') INTO codex FROM omni_settings WHERE owner_uid=p_owner;
      photo_target:=CASE WHEN coalesce(s.sources->>'photo_confirmed','false')='true' THEN NULL WHEN codex THEN omni_photo_followup_target(p_owner,c.id,s.sources->'products') END;
      INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id,auto_image_order)
        VALUES(p_owner,c.id,s.id,btrim(s.answer),s.id,CASE WHEN codex THEN 0 ELSE NULL END) ON CONFLICT(owner_uid,request_key) DO NOTHING;
      IF FOUND AND coalesce(s.sources->>'suppress_automatic_photos','false')<>'true' AND coalesce(s.sources->>'photo_offer_pending','false')<>'true' AND EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock AND agent_share_images)
        AND jsonb_typeof(s.sources->'products')='array'
        AND (coalesce(s.sources->>'photo_confirmed','false')='true' OR NOT codex OR photo_target IS NOT NULL OR public.omni_conversational_photo_acceptance(p_owner,c.id) OR public.omni_agent_should_share_images((
          SELECT m.body FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=c.id
            AND m.direction='incoming' AND m.status<>'deleted' AND m.body IS NOT NULL
          ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1
        ))) THEN
        n:=CASE WHEN codex THEN 1 ELSE 0 END;
        verified_photos:=0;
        FOR p IN SELECT value FROM jsonb_array_elements(s.sources->'products') WITH ORDINALITY AS items(value,position) ORDER BY position LIMIT 12 LOOP
          IF coalesce(p->>'id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            OR coalesce(p->>'price','') !~ '^[0-9]+(\.[0-9]+)?$' THEN CONTINUE; END IF;
          pid:=(p->>'id')::uuid; price:=(p->>'price')::numeric;
          IF photo_target IS NOT NULL AND pid<>photo_target THEN CONTINUE; END IF;
          photo:=omni_agent_photo(p_owner,pid,price);
          IF photo_target IS NOT NULL AND photo IS NULL THEN CONTINUE; END IF;
          caption:=left(p->>'name',140)||' - $ '||omni_agent_price(price)||CASE WHEN photo IS NULL THEN ' (foto no disponible)' ELSE '' END;
          IF n=0 THEN
            UPDATE omni_outbox SET body=caption,auto_product_id=pid,auto_product_price=price,auto_image_order=0
              WHERE owner_uid=p_owner AND request_key=s.id;
          ELSE
            INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id,auto_product_id,auto_product_price,auto_image_order,available_at)
              VALUES(p_owner,c.id,gen_random_uuid(),caption,s.id,pid,price,n,now()+make_interval(secs=>n));
          END IF;
          n:=n+1;
          IF photo IS NOT NULL THEN verified_photos:=verified_photos+1; END IF;
        END LOOP;
        -- Short acceptances refer to the delivered offer. Use a verified
        -- introduction when photos were queued, even if the model said it had none.
        IF codex AND verified_photos>0 AND (s.answer='¿Podés contarme un poco más sobre lo que necesitás?'
          OR public.omni_conversational_photo_acceptance(p_owner,c.id)) THEN
          UPDATE omni_outbox SET body='Te paso las opciones disponibles con sus precios.'
          WHERE owner_uid=p_owner AND request_key=s.id AND auto_suggestion_id=s.id
            AND auto_product_id IS NULL AND status='pending';
        END IF;
      END IF;
    END IF;
  END LOOP;
  RETURN QUERY SELECT o.id FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.auto_suggestion_id IS NOT NULL
    AND o.status IN ('pending','retry') AND o.available_at <= now()
    ORDER BY o.available_at,o.created_at LIMIT 5;
END $function$;

-- Snapshot the same response preferences in isolated teaching simulations.
ALTER TABLE public.ai_teaching_simulations ADD COLUMN response_profile jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_manage_before_profile;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_manage_before_profile(text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_simulation_manage(p_action text,p_id uuid DEFAULT NULL,p_candidate uuid DEFAULT NULL,p_questions jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); result jsonb; profile jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  result:=ai_teaching_simulation_manage_before_profile(p_action,p_id,p_candidate,p_questions);
  IF p_action='create' THEN
    profile:=ai_omni_response_profile(own);
    UPDATE ai_teaching_simulations SET response_profile=profile WHERE owner_uid=own AND id=(result->>'id')::uuid;
  ELSE
    SELECT response_profile INTO profile FROM ai_teaching_simulations WHERE owner_uid=own AND id=p_id;
  END IF;
  RETURN result||jsonb_build_object('response_profile',coalesce(profile,'{}'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) TO authenticated;

ALTER FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_worker_before_profile;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_worker_before_profile(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_simulation_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_result jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; sim ai_teaching_simulations%ROWTYPE; sid uuid;
BEGIN
  result:=ai_teaching_simulation_worker_before_profile(p_action,p_owner,p_worker,p_id,p_result);
  IF p_action='claim' AND result IS NOT NULL THEN
    sid:=(result->>'id')::uuid;
    SELECT * INTO sim FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=sid AND worker_id=p_worker AND status='processing';
    IF NOT FOUND OR sim.response_profile IS DISTINCT FROM ai_omni_response_profile(p_owner) THEN
      UPDATE ai_teaching_simulations SET status='failed',error_code='sources_changed',worker_id=NULL,lease_until=NULL,updated_at=now()
        WHERE owner_uid=p_owner AND id=sid AND worker_id=p_worker AND status='processing';
      RETURN NULL;
    END IF;
    RETURN result||jsonb_build_object('response_profile',sim.response_profile);
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
