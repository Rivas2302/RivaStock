-- Conversation context and configurable local model for the omnichannel agent.
ALTER TABLE public.omni_settings ADD COLUMN agent_text_model text NOT NULL DEFAULT 'qwen-0.6b'
  CHECK (agent_text_model IN ('qwen-0.6b','qwen-1.7b'));

CREATE FUNCTION public.omni_agent_terms(p_text text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT coalesce(array_agg(DISTINCT w ORDER BY w),'{}'::text[])
  FROM regexp_split_to_table(omni_agent_normalize(left(coalesce(p_text,''),1500)),' +') w
  WHERE length(w)>=3 AND w NOT IN (
    'hola','buenas','buenos','dias','tardes','noches','necesito','busco','quiero','tenes','tienen','venden','precio','precios',
    'cuanto','cuesta','cuestan','sale','salen','vale','valen','barato','barata','baratos','baratas','economico','economica',
    'economicos','economicas','disponible','disponibles','stock','opciones','opcion','foto','fotos','imagen','imagenes',
    'mostrame','mostrar','mostra','ver','todos','todas','lista','listame','listado','catalogo','para','por','favor','con',
    'una','uno','del','los','las','que','mas','algo','tengo','tendras','puedes','podes','podrias','sobre','son','otros','otras',
    'otro','otra','siguiente','siguientes','continuar','alternativa','alternativas','modelo','modelos','esos','esas','ese','esa',
    'eso','este','esta','esto','anterior','mismo','misma','primero','primera','primer','segundo','segunda','tercero','tercera',
    'tercer','cuarto','cuarta','quinto','quinta','ultimo','ultima','cual','cuales','hay','gracias','porfa'
  )
$$;
CREATE FUNCTION public.omni_agent_same_term(a text,b text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT a=b OR a||'s'=b OR a||'es'=b OR b||'s'=a OR b||'es'=a
$$;

CREATE FUNCTION public.omni_agent_chat_history(p_owner uuid,p_conversation uuid) RETURNS jsonb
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
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 12
  ) recent
$$;
REVOKE ALL ON FUNCTION public.omni_agent_terms(text),public.omni_agent_same_term(text,text),
  public.omni_agent_chat_history(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_terms(text),public.omni_agent_same_term(text,text),
  public.omni_agent_chat_history(uuid,uuid) TO service_role;


CREATE FUNCTION public.omni_agent_faq_match(p_faq jsonb,p_question text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE f jsonb; q text; fq text; qt text[]; ft text[]; best text; matches integer:=0; aspect_q text; aspect_f text;
BEGIN
  IF jsonb_typeof(p_faq) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
  q:=omni_agent_normalize(p_question);
  aspect_q:=CASE WHEN q ~ '\m(cuanto|precio|precios|costo|costos|cuesta|cuestan|sale|salen|vale|valen|gratis)\M' THEN 'price'
    WHEN q ~ '\m(cuando|tarda|tardan|demora|demoran|tiempo|dias|horas)\M' THEN 'time'
    WHEN q ~ '\m(donde|direccion|ubicacion|ubicados|queda|quedan)\M' THEN 'place' ELSE 'general' END;
  SELECT coalesce(array_agg(t),'{}'::text[]) INTO qt FROM unnest(omni_agent_terms(q)) t
    WHERE t NOT IN ('hacen','hace','hacer','realizan','realiza','realizar','envian','envia','mandan','manda','tienen','tiene','tener','hola','pasas','pasame');
  IF cardinality(qt)=0 THEN RETURN NULL; END IF;
  FOR f IN SELECT value FROM jsonb_array_elements(p_faq) LOOP
    fq:=omni_agent_normalize(f->>'question');
    aspect_f:=CASE WHEN fq ~ '\m(cuanto|precio|precios|costo|costos|cuesta|cuestan|sale|salen|vale|valen|gratis)\M' THEN 'price'
      WHEN fq ~ '\m(cuando|tarda|tardan|demora|demoran|tiempo|dias|horas)\M' THEN 'time'
      WHEN fq ~ '\m(donde|direccion|ubicacion|ubicados|queda|quedan)\M' THEN 'place' ELSE 'general' END;
    IF aspect_q<>aspect_f THEN CONTINUE; END IF;
    SELECT coalesce(array_agg(t),'{}'::text[]) INTO ft FROM unnest(omni_agent_terms(fq)) t
      WHERE t NOT IN ('hacen','hace','hacer','realizan','realiza','realizar','envian','envia','mandan','manda','tienen','tiene','tener','hola','pasas','pasame');
    IF cardinality(ft)=0 OR EXISTS(SELECT 1 FROM unnest(qt) a WHERE NOT EXISTS(SELECT 1 FROM unnest(ft) b WHERE omni_agent_same_term(a,b)))
      OR EXISTS(SELECT 1 FROM unnest(ft) b WHERE NOT EXISTS(SELECT 1 FROM unnest(qt) a WHERE omni_agent_same_term(a,b))) THEN CONTINUE; END IF;
    IF best IS NULL THEN best:=f->>'answer'; matches:=1;
    ELSIF best IS DISTINCT FROM f->>'answer' THEN matches:=2; END IF;
  END LOOP;
  IF matches=1 THEN RETURN best; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.omni_agent_faq_match(jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_faq_match(jsonb,text) TO service_role;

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
      CASE WHEN v_has_more THEN E'\nPara ver más opciones, escribime «más».' ELSE '' END
      INTO answer FROM jsonb_array_elements(products) WITH ORDINALITY a(v,n);
    EXIT WHEN length(answer)<=990 OR jsonb_array_length(products)<=1;
    v_has_more:=true;
    products:=products-(jsonb_array_length(products)-1);
  END LOOP;
  RETURN jsonb_build_object('answer',left(answer,1000),'products',products,'stockQuery',v_query,
    'stockSeen',CASE WHEN cardinality(v_only)>0 THEN coalesce(v_previous->'stockSeen','[]'::jsonb) ELSE to_jsonb(v_seen)||coalesce((SELECT jsonb_agg(v->>'id') FROM jsonb_array_elements(products) v),'[]'::jsonb) END);
END $function$;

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
    OR (p_config ? 'textModel' AND (jsonb_typeof(p_config->'textModel') IS DISTINCT FROM 'string' OR p_config->>'textModel' NOT IN ('qwen-0.6b','qwen-1.7b')))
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
    VALUES(own,(p_config->>'fullStock')::boolean,(p_config->>'shareImages')::boolean,btrim(p_config->>'greeting'),btrim(p_config->>'fallback'),p_config->'faq',coalesce((p_config->>'multimedia')::boolean,false),coalesce((p_config->>'photoBatchSize')::integer,8),coalesce(p_config->>'textModel','qwen-0.6b'))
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
    RETURN jsonb_build_object('id',s.id,'question',coalesce(q,''),'media',media,'history',omni_agent_chat_history(p_owner,c.id),'model',coalesce((SELECT agent_text_model FROM omni_settings WHERE owner_uid=p_owner),'qwen-0.6b'));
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
