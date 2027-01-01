CREATE OR REPLACE FUNCTION public.ai_omni_verified_photo_products(p_owner uuid,p_products jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE item jsonb; p record; result jsonb:='[]'::jsonb; seen uuid[]:='{}';
BEGIN
  IF jsonb_typeof(p_products) IS DISTINCT FROM 'array' THEN RETURN result; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_products) WITH ORDINALITY t(value,n) ORDER BY n LIMIT 12 LOOP
    IF coalesce(item->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN CONTINUE; END IF;
    SELECT id,name,sale_price INTO p FROM products WHERE user_id=p_owner AND id=(item->>'id')::uuid AND stock>0;
    IF NOT FOUND OR p.sale_price IS NULL OR p.sale_price<0 OR p.id=ANY(seen) THEN CONTINUE; END IF;
    IF omni_agent_photo(p_owner,p.id,p.sale_price) IS NULL THEN CONTINUE; END IF;
    result:=result||jsonb_build_array(item||jsonb_build_object('id',p.id,'name',p.name,'price',p.sale_price,'availability','in_stock'));
    seen:=array_append(seen,p.id);
    IF jsonb_array_length(result)>=8 THEN EXIT; END IF;
  END LOOP;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.ai_omni_accepted_photo_offer(p_owner uuid,p_conversation uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE latest record; previous record; products_json jsonb; offer text:='¿Querés que te pase fotos y precios de las opciones disponibles?';
BEGIN
  SELECT * INTO latest FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation AND status<>'deleted'
    ORDER BY occurred_at DESC,id DESC LIMIT 1;
  IF NOT FOUND OR latest.direction<>'incoming' OR latest.occurred_at<now()-interval '24 hours'
    OR omni_agent_normalize(latest.body) !~ '^(si|dale|ok|bueno|por favor|si dale|dale por favor|si por favor|si dale por favor)$' THEN RETURN NULL; END IF;
  SELECT * INTO previous FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation AND status<>'deleted'
    AND (occurred_at,id)<(latest.occurred_at,latest.id) ORDER BY occurred_at DESC,id DESC LIMIT 1;
  IF NOT FOUND OR previous.direction<>'outgoing' OR previous.occurred_at<now()-interval '24 hours'
    OR right(btrim(coalesce(previous.body,'')),length(offer))<>offer THEN RETURN NULL; END IF;
  SELECT s.sources->'photo_offer_products' INTO products_json FROM omni_outbox o JOIN omni_suggestions s
    ON s.id=o.auto_suggestion_id AND s.owner_uid=o.owner_uid AND s.conversation_id=o.conversation_id
    WHERE o.owner_uid=p_owner AND o.conversation_id=p_conversation AND o.body=previous.body
      AND o.status IN ('accepted','sent','delivered','read') AND o.auto_product_id IS NULL
    ORDER BY o.created_at DESC LIMIT 1;
  IF products_json IS NULL THEN RETURN NULL; END IF;
  products_json:=ai_omni_verified_photo_products(p_owner,products_json);
  RETURN CASE WHEN jsonb_array_length(products_json)>0 THEN products_json ELSE NULL END;
END $$;

CREATE OR REPLACE FUNCTION public.ai_omni_matching_photo_products(p_owner uuid,p_products jsonb,p_query text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(x.value ORDER BY x.n),'[]'::jsonb)
  FROM jsonb_array_elements(ai_omni_verified_photo_products(p_owner,p_products)) WITH ORDINALITY x(value,n)
  WHERE ai_omni_product_name_matches(x.value->>'name',p_query)
$$;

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
  IF ai_omni_delivery_cost_question(q) THEN quote:=ai_omni_verified_local_delivery(p_owner,s.conversation_id,q); END IF;
  IF plan->>'intent'='delivery' AND plan->>'reference' IS DISTINCT FROM 'new' AND quote IS NOT NULL THEN
    RETURN quote->>'answer';
  END IF;
  IF plan->>'intent' IS DISTINCT FROM 'product' OR plan->>'reference' IS DISTINCT FROM 'new'
    OR coalesce((plan->>'selected')::boolean,false) OR nullif(plan->>'productQuery','') IS NULL THEN RETURN NULL; END IF;
  photos:=ai_omni_matching_photo_products(p_owner,s.sources->'products',plan->>'productQuery');
  IF jsonb_array_length(photos)>0 AND NOT (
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
      IF FOUND AND coalesce(s.sources->>'photo_offer_pending','false')<>'true' AND EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock AND agent_share_images)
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

REVOKE ALL ON FUNCTION public.ai_omni_verified_photo_products(uuid,jsonb), public.ai_omni_matching_photo_products(uuid,jsonb,text), public.ai_omni_accepted_photo_offer(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_verified_photo_products(uuid,jsonb), public.ai_omni_matching_photo_products(uuid,jsonb,text), public.ai_omni_accepted_photo_offer(uuid,uuid) TO service_role;

