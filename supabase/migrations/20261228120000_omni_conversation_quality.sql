-- Keep product cards separate in outbound messaging and preserve a wider conversation window.

CREATE OR REPLACE FUNCTION public.omni_agent_stock_page(p_owner uuid, p_question text, p_conversation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE cfg omni_settings%ROWTYPE; q text; f jsonb; products jsonb; answer text; is_cheap boolean; v_query text; v_seen uuid[] := '{}'::uuid[]; v_more boolean := false; v_has_more boolean := false; v_previous jsonb; v_faq_answer text; v_terms text[]; v_prev_terms text[]; v_new_terms text[]; v_overlap boolean; v_ref integer; v_selected jsonb; v_only uuid[] := '{}'::uuid[]; v_color_pattern text;
BEGIN
  SELECT * INTO cfg FROM omni_settings WHERE owner_uid=p_owner;
  IF NOT FOUND THEN RETURN NULL; END IF;
  q := omni_agent_normalize(left(p_question,1500));
  IF q='' THEN RETURN NULL; END IF;
  v_query:=left(p_question,1500);
  v_terms:=omni_agent_terms(q);
  IF p_conversation IS NOT NULL THEN
    SELECT s.sources INTO v_previous FROM omni_suggestions s JOIN omni_outbox o
      ON o.owner_uid=s.owner_uid AND o.auto_suggestion_id=s.id AND o.request_key=s.id AND o.status='accepted'
      WHERE s.owner_uid=p_owner AND s.conversation_id=p_conversation AND s.created_at>now()-interval '24 hours'
        AND jsonb_typeof(s.sources->'products')='array' AND jsonb_array_length(s.sources->'products')>0
        AND nullif(s.sources->>'stockQuery','') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM omni_suggestions newer JOIN omni_outbox sent
          ON sent.owner_uid=newer.owner_uid AND sent.auto_suggestion_id=newer.id AND sent.request_key=newer.id AND sent.status='accepted'
          WHERE newer.owner_uid=p_owner AND newer.conversation_id=p_conversation
            AND (newer.created_at,newer.id)>(s.created_at,s.id) AND nullif(newer.sources->>'stockQuery','') IS NULL)
        AND NOT EXISTS (SELECT 1 FROM omni_outbox manual WHERE manual.owner_uid=p_owner AND manual.conversation_id=p_conversation
          AND manual.auto_suggestion_id IS NULL AND manual.status='accepted' AND manual.created_at>s.created_at)
      ORDER BY s.created_at DESC,s.id DESC LIMIT 1;
  END IF;
  IF v_previous IS NOT NULL THEN
    v_prev_terms:=omni_agent_terms(v_previous->>'stockQuery');
    SELECT coalesce(array_agg(t),'{}'::text[]) INTO v_new_terms FROM unnest(v_terms) t
      WHERE NOT EXISTS (SELECT 1 FROM unnest(v_prev_terms) p WHERE omni_agent_same_term(t,p));
    v_overlap:=EXISTS (SELECT 1 FROM unnest(v_terms) t CROSS JOIN unnest(v_prev_terms) p WHERE omni_agent_same_term(t,p));
    IF q ~ '\m(mas|otros|otras|otro|otra|siguiente|siguientes|continuar)\M'
      AND q !~ '\m(mas barato|mas barata|mas baratos|mas baratas|mas economico|mas economica|mas economicos|mas economicas)\M'
      AND (cardinality(v_terms)=0 OR v_overlap) THEN
      SELECT coalesce(array_agg(x::uuid),'{}'::uuid[]) INTO v_seen FROM jsonb_array_elements_text(v_previous->'stockSeen') x
        WHERE x ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
      v_more:=true;
      IF cardinality(v_new_terms)=0 THEN v_query:=v_previous->>'stockQuery';
      ELSE v_query:=left((v_previous->>'stockQuery')||' '||p_question,1500); END IF;
      q:=omni_agent_normalize(v_query);
    ELSE
      v_ref:=CASE
        WHEN q ~ '\m(primero|primera|primer)\M' THEN 0
        WHEN q ~ '\m(segundo|segunda)\M' THEN 1
        WHEN q ~ '\m(tercero|tercera|tercer)\M' THEN 2
        WHEN q ~ '\m(cuarto|cuarta)\M' THEN 3
        WHEN q ~ '\m(quinto|quinta)\M' THEN 4
        WHEN q ~ '\m(ultimo|ultima)\M' THEN jsonb_array_length(v_previous->'products')-1
        ELSE NULL END;
      IF v_ref IS NOT NULL AND (cardinality(v_terms)=0 OR v_overlap) THEN
        v_selected:=v_previous->'products'->v_ref;
        IF v_selected IS NULL THEN RETURN jsonb_build_object('answer','¿A cuál de las opciones te referís? Decime el nombre o el número.','products','[]'::jsonb,'stockQuery',v_previous->>'stockQuery','stockSeen',v_previous->'stockSeen'); END IF;
      ELSIF cardinality(v_terms)=0 AND q ~ '\m(mas barato|mas barata|mas baratos|mas baratas|mas economico|mas economica)\M' THEN
        v_query:=left((v_previous->>'stockQuery')||' barato',1500); q:=omni_agent_normalize(v_query);
      ELSIF cardinality(v_terms)=0 AND q ~ '\m(ese|esa|eso|este|esta|esto|anterior|mismo|misma|cuanto sale|cuanto cuesta|precio)\M' THEN
        IF jsonb_array_length(v_previous->'products')=1 THEN v_selected:=v_previous->'products'->0;
        ELSE
          RETURN jsonb_build_object('answer','¿A cuál de las opciones te referís? Podés decirme el nombre o el número de la opción.',
            'products','[]'::jsonb,'stockQuery',v_previous->>'stockQuery','stockSeen',v_previous->'stockSeen');
        END IF;
      ELSIF cardinality(v_terms)>0 AND NOT v_overlap AND q ~ '\m(azul|azules|rojo|roja|rojos|rojas|negro|negra|negros|negras|blanco|blanca|blancos|blancas|verde|verdes|rosa|rosas|amarillo|amarilla|amarillos|amarillas|gris|grises|violeta|violetas)\M'
        AND cardinality(v_terms)<=2 AND q ~ '\m(y|en|el|la|tenes|tienen|hay)\M' THEN
        v_query:=left(regexp_replace(v_previous->>'stockQuery','\m(azul|azules|rojo|roja|rojos|rojas|negro|negra|negros|negras|blanco|blanca|blancos|blancas|verde|verdes|rosa|rosas|amarillo|amarilla|amarillos|amarillas|gris|grises|violeta|violetas)\M','','gi')||' '||p_question,1500);
        q:=omni_agent_normalize(v_query);
      END IF;
      IF v_selected IS NOT NULL AND coalesce(v_selected->>'id','') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_only:=ARRAY[(v_selected->>'id')::uuid]; v_query:=v_previous->>'stockQuery'; q:=omni_agent_normalize(v_query);
      END IF;
    END IF;
  END IF;
  IF q ~ '^(todos|todas) ' THEN v_query:='quiero '||v_query; q:=omni_agent_normalize(v_query); END IF;
  v_color_pattern:=CASE
    WHEN q ~ '\m(azul|azules)\M' THEN '\m(azul|azules)\M'
    WHEN q ~ '\m(rojo|roja|rojos|rojas)\M' THEN '\m(rojo|roja|rojos|rojas)\M'
    WHEN q ~ '\m(negro|negra|negros|negras)\M' THEN '\m(negro|negra|negros|negras)\M'
    WHEN q ~ '\m(blanco|blanca|blancos|blancas)\M' THEN '\m(blanco|blanca|blancos|blancas)\M'
    WHEN q ~ '\m(verde|verdes)\M' THEN '\m(verde|verdes)\M'
    WHEN q ~ '\m(rosa|rosas)\M' THEN '\m(rosa|rosas)\M'
    WHEN q ~ '\m(amarillo|amarilla|amarillos|amarillas)\M' THEN '\m(amarillo|amarilla|amarillos|amarillas)\M'
    WHEN q ~ '\m(gris|grises)\M' THEN '\m(gris|grises)\M'
    WHEN q ~ '\m(violeta|violetas)\M' THEN '\m(violeta|violetas)\M' END;
  IF NOT v_more AND cardinality(v_only)=0 THEN
    FOR f IN SELECT value FROM jsonb_array_elements(cfg.agent_faq) LOOP
      IF q=omni_agent_normalize(f->>'question') THEN
        RETURN jsonb_build_object('answer',f->>'answer','products','[]'::jsonb);
      END IF;
    END LOOP;
  END IF;
  IF NOT v_more AND cardinality(v_only)=0 THEN
    v_faq_answer:=omni_agent_faq_match(cfg.agent_faq,p_question);
    IF v_faq_answer IS NOT NULL THEN RETURN jsonb_build_object('answer',v_faq_answer,'products','[]'::jsonb); END IF;
  END IF;
  IF q ~ '^(hola|buenas|buen dia|buenos dias|buenas tardes|buenas noches|que tal)$' THEN
    RETURN jsonb_build_object('answer',cfg.agent_greeting,'products','[]'::jsonb);
  END IF;
  -- Policy, delivery and order questions need the knowledge path even if they mention a product.
  IF omni_agent_normalize(p_question) ~ '\m(garantia|garantias|envio|envios|entrega|entregas|devolucion|devoluciones|cambio|cambios|pedido|pedidos|factura|facturas|pago|pagos|horario|horarios|abren|cierran|direccion|sucursal|sucursales)\M' THEN RETURN NULL; END IF;
  IF NOT cfg.agent_full_stock OR q !~ '\m(necesito|busco|quiero|tenes|tienen|hay|venden|precio|precios|cuanto|cuesta|cuestan|sale|salen|barato|barata|baratos|baratas|economico|economica|disponible|disponibles|stock|opciones|foto|fotos|imagen|imagenes|mostrame|mostrar|mostra|ver)\M'
    THEN RETURN NULL; END IF;
  is_cheap := q ~ '\m(barato|barata|baratos|baratas|economico|economica|menor precio)\M';
  WITH terms AS (
    SELECT unnest(omni_agent_terms(q)) AS w
  ), scored AS (
    SELECT p.*, (SELECT count(*) FROM terms t WHERE EXISTS (
      SELECT 1 FROM regexp_split_to_table(omni_agent_normalize(coalesce(p.name,'')||' '||coalesce(p.category,'')),' +') pw
      WHERE pw=t.w OR pw||'s'=t.w OR pw||'es'=t.w OR t.w||'s'=pw OR t.w||'es'=pw
    )) AS score,
    NOT EXISTS (SELECT 1 FROM terms t WHERE t.w ~ '[a-z].*[0-9]|[0-9].*[a-z]' AND NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(omni_agent_normalize(coalesce(p.name,'')),' +') pw WHERE pw=t.w
    )) AS model_ok
    FROM products p WHERE p.user_id=p_owner AND p.stock>0 AND NOT coalesce(p.catalog_only,false)
      AND p.sale_price>0 AND p.name IS NOT NULL AND NOT (p.id=ANY(v_seen))
      AND (cardinality(v_only)=0 OR p.id=ANY(v_only))
      AND (v_color_pattern IS NULL OR omni_agent_normalize(coalesce(p.name,'')||' '||coalesce(p.description,'')) ~ v_color_pattern)
  ), chosen AS (
    SELECT * FROM scored WHERE (score>0 OR cardinality(v_only)>0) AND model_ok
    ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id LIMIT (greatest(1,least(cfg.agent_photo_batch_size,12))+1)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',left(name,140),'price',sale_price,
    'availability','in_stock','imageUrl',(
      SELECT u FROM unnest(array_prepend(image_url,coalesce(images,'{}'::text[]))) WITH ORDINALITY AS im(u,n)
      WHERE u ~ '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/' AND length(u)<=1500 ORDER BY n LIMIT 1
    )) ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id),'[]'::jsonb)
    INTO products FROM chosen;
  IF jsonb_array_length(products)=0 THEN
    IF cardinality(v_only)>0 THEN RETURN jsonb_build_object('answer','Esa opción ya no está disponible. ¿Querés que busque alternativas?','products','[]'::jsonb,'stockQuery',v_query,'stockSeen',coalesce(v_previous->'stockSeen','[]'::jsonb)); END IF;
    IF v_more THEN RETURN jsonb_build_object('answer','Ya te mostré todas las opciones disponibles para esa búsqueda. ¿Querés buscar otro producto?',
      'products','[]'::jsonb,'stockQuery',v_query,'stockSeen',to_jsonb(v_seen)); END IF;
    RETURN NULL;
  END IF;
  v_has_more:=jsonb_array_length(products)>greatest(1,least(cfg.agent_photo_batch_size,12));
  WHILE jsonb_array_length(products)>greatest(1,least(cfg.agent_photo_batch_size,12)) LOOP
    products:=products-(jsonb_array_length(products)-1);
  END LOOP;
  LOOP
    SELECT 'Te puedo ofrecer estas opciones:'||E'\n'||string_agg('• '||(v->>'name')||' · $ '||
      omni_agent_price((v->>'price')::numeric)||' (disponible)',E'\n' ORDER BY n)||
      CASE WHEN v_has_more THEN E'\nSi queres otras opciones, decime que tipo de producto buscas.' ELSE '' END
      INTO answer FROM jsonb_array_elements(products) WITH ORDINALITY a(v,n);
    EXIT WHEN length(answer)<=990 OR jsonb_array_length(products)<=1;
    v_has_more:=true;
    products:=products-(jsonb_array_length(products)-1);
  END LOOP;
  RETURN jsonb_build_object('answer',left(answer,1000),'products',products,'stockQuery',v_query,
    'stockSeen',CASE WHEN cardinality(v_only)>0 THEN coalesce(v_previous->'stockSeen','[]'::jsonb) ELSE to_jsonb(v_seen)||coalesce((SELECT jsonb_agg(v->>'id') FROM jsonb_array_elements(products) v),'[]'::jsonb) END);
END $function$;

CREATE OR REPLACE FUNCTION public.omni_agent_chat_history(p_owner uuid,p_conversation uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN direction='incoming' THEN 'customer' ELSE 'assistant' END,
    'text',left(body,700)) ORDER BY occurred_at,id),'[]'::jsonb)
  FROM (
    SELECT m.id,m.direction,m.body,m.occurred_at FROM omni_messages m
    JOIN omni_conversations c ON c.id=m.conversation_id AND c.owner_uid=p_owner
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.status<>'deleted'
      AND m.direction IN ('incoming','outgoing') AND nullif(btrim(m.body),'') IS NOT NULL
      AND m.occurred_at <= (SELECT max(o.occurred_at) FROM omni_messages o
        WHERE o.owner_uid=p_owner AND o.conversation_id=p_conversation AND o.direction='outgoing' AND o.status<>'deleted')
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 24
  ) recent
$$;
REVOKE ALL ON FUNCTION public.omni_agent_chat_history(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_chat_history(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.omni_auto_prepare(p_owner uuid)
 RETURNS TABLE(outbox_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE candidate record; s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; p jsonb; n integer; pid uuid; price numeric; photo text; caption text;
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
      INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id)
        VALUES(p_owner,c.id,s.id,btrim(s.answer),s.id) ON CONFLICT(owner_uid,request_key) DO NOTHING;
      IF FOUND AND EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock AND agent_share_images)
        AND jsonb_typeof(s.sources->'products')='array' THEN
        n:=0;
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
NOTIFY pgrst,'reload schema';
