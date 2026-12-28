-- Configurable product batches and continuation for the omnichannel agent.
ALTER TABLE public.omni_settings ADD COLUMN agent_photo_batch_size integer NOT NULL DEFAULT 8
  CHECK (agent_photo_batch_size BETWEEN 1 AND 12);

CREATE FUNCTION public.omni_agent_stock_page(p_owner uuid,p_question text,p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cfg omni_settings%ROWTYPE; q text; f jsonb; products jsonb; answer text; is_cheap boolean; v_query text; v_seen uuid[] := '{}'::uuid[]; v_more boolean := false; v_has_more boolean := false; v_previous jsonb;
BEGIN
  SELECT * INTO cfg FROM omni_settings WHERE owner_uid=p_owner;
  IF NOT FOUND THEN RETURN NULL; END IF;
  q := omni_agent_normalize(left(p_question,1500));
  IF q='' THEN RETURN NULL; END IF;
  v_query:=left(p_question,1500);
  IF regexp_replace(q,' (por favor|porfa|gracias)$','','g') ~ '^(mas|ver mas|mostrame mas|mostra mas|dame mas|otra opcion|otras opciones|siguiente|siguientes|continuar|todos|todas|ver todos|ver todas|mostrame todos|mostrame todas)$' THEN
    IF p_conversation IS NULL THEN RETURN NULL; END IF;
    SELECT s.sources INTO v_previous FROM omni_suggestions s JOIN omni_outbox o
      ON o.owner_uid=s.owner_uid AND o.auto_suggestion_id=s.id AND o.request_key=s.id AND o.status='accepted'
      WHERE s.owner_uid=p_owner AND s.conversation_id=p_conversation AND s.created_at>now()-interval '24 hours'
      ORDER BY s.created_at DESC,s.id DESC LIMIT 1;
    IF v_previous IS NULL OR jsonb_typeof(v_previous->'stockSeen') IS DISTINCT FROM 'array'
      OR nullif(v_previous->>'stockQuery','') IS NULL THEN RETURN NULL; END IF;
    v_query:=v_previous->>'stockQuery';
    SELECT coalesce(array_agg(x::uuid),'{}'::uuid[]) INTO v_seen FROM jsonb_array_elements_text(v_previous->'stockSeen') x
      WHERE x ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
    v_more:=true;
    q:=omni_agent_normalize(v_query);
  ELSIF q ~ '^(todos|todas) ' THEN
    v_query:='quiero '||v_query;
    q:=omni_agent_normalize(v_query);
  END IF;
  FOR f IN SELECT value FROM jsonb_array_elements(cfg.agent_faq) LOOP
    IF q=omni_agent_normalize(f->>'question') THEN
      RETURN jsonb_build_object('answer',f->>'answer','products','[]'::jsonb);
    END IF;
  END LOOP;
  IF q ~ '^(hola|buenas|buen dia|buenos dias|buenas tardes|buenas noches|que tal)$' THEN
    RETURN jsonb_build_object('answer',cfg.agent_greeting,'products','[]'::jsonb);
  END IF;
  IF NOT cfg.agent_full_stock OR q !~ '\m(necesito|busco|quiero|tenes|tienen|hay|venden|precio|precios|cuanto|cuesta|cuestan|sale|salen|barato|barata|baratos|baratas|economico|economica|disponible|disponibles|stock|opciones|foto|fotos|imagen|imagenes|mostrame|mostrar|mostra|ver)\M'
    THEN RETURN NULL; END IF;
  is_cheap := q ~ '\m(barato|barata|baratos|baratas|economico|economica|menor precio)\M';
  WITH terms AS (
    SELECT DISTINCT w
    FROM regexp_split_to_table(q,' +') w
    WHERE length(w)>=3 AND w NOT IN ('hola','buenas','buenos','dias','tardes','noches','necesito','busco','quiero','tenes','tienen','venden','precio','precios','cuanto','cuesta','cuestan','sale','salen','barato','barata','baratos','baratas','economico','economica','disponible','disponibles','stock','opciones','foto','fotos','imagen','imagenes','mostrame','mostrar','mostra','ver','todos','todas','lista','listame','listado','catalogo','para','por','favor','con','una','uno','del','los','las','que','mas','algo','tengo','tendras','puedes','podes','podrias','sobre','me','de','el','la','un','en','es','son')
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
  ), chosen AS (
    SELECT * FROM scored WHERE score>0 AND model_ok
    ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id LIMIT (greatest(1,least(cfg.agent_photo_batch_size,12))+1)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',left(name,140),'price',sale_price,
    'availability','in_stock','imageUrl',(
      SELECT u FROM unnest(array_prepend(image_url,coalesce(images,'{}'::text[]))) WITH ORDINALITY AS im(u,n)
      WHERE u ~ '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/' AND length(u)<=1500 ORDER BY n LIMIT 1
    )) ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id),'[]'::jsonb)
    INTO products FROM chosen;
  IF jsonb_array_length(products)=0 THEN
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
    'stockSeen',to_jsonb(v_seen)||coalesce((SELECT jsonb_agg(v->>'id') FROM jsonb_array_elements(products) v),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.omni_agent_fast_answer(p_owner uuid,p_question text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT public.omni_agent_stock_page(p_owner,p_question,NULL)
$$;
REVOKE ALL ON FUNCTION public.omni_agent_stock_page(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_stock_page(uuid,text,uuid) TO service_role;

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
  result := omni_agent_stock_page(NEW.owner_uid,q,NEW.conversation_id);
  IF result IS NOT NULL THEN
    UPDATE omni_suggestions SET status='ready',answer=result->>'answer',available_at=now()+interval '1 second',
      sources=jsonb_build_object('documents','[]'::jsonb)|| (result-'answer') WHERE id=NEW.id;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.omni_auto_prepare(p_owner uuid)
 RETURNS TABLE(outbox_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE candidate record; s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; p jsonb; n integer; pid uuid; price numeric; photo text;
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
          IF photo IS NULL THEN CONTINUE; END IF;
          IF n=0 THEN
            UPDATE omni_outbox SET auto_product_id=pid,auto_product_price=price,auto_image_order=0
              WHERE owner_uid=p_owner AND request_key=s.id;
          ELSE
            INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id,auto_product_id,auto_product_price,auto_image_order,available_at)
              VALUES(p_owner,c.id,gen_random_uuid(),left(p->>'name',140)||' · $ '||omni_agent_price(price),s.id,pid,price,n,now()+make_interval(secs=>n));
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

CREATE OR REPLACE FUNCTION public.omni_agent_settings(p_config jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid := omni_owner_for('admin'); f jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF jsonb_typeof(p_config) IS DISTINCT FROM 'object'
    OR (p_config ? 'photoBatchSize' AND (jsonb_typeof(p_config->'photoBatchSize') IS DISTINCT FROM 'number'
      OR coalesce(p_config->>'photoBatchSize','') !~ '^(1[0-2]|[1-9])$'))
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
  INSERT INTO omni_settings(owner_uid,agent_full_stock,agent_share_images,agent_greeting,agent_fallback,agent_faq,agent_multimedia_enabled,agent_photo_batch_size)
    VALUES(own,(p_config->>'fullStock')::boolean,(p_config->>'shareImages')::boolean,btrim(p_config->>'greeting'),btrim(p_config->>'fallback'),p_config->'faq',coalesce((p_config->>'multimedia')::boolean,false),coalesce((p_config->>'photoBatchSize')::integer,8))
  ON CONFLICT(owner_uid) DO UPDATE SET agent_full_stock=excluded.agent_full_stock,
    agent_share_images=excluded.agent_share_images,agent_greeting=excluded.agent_greeting,
    agent_fallback=excluded.agent_fallback,agent_faq=excluded.agent_faq,
    agent_photo_batch_size=CASE WHEN p_config ? 'photoBatchSize' THEN excluded.agent_photo_batch_size ELSE omni_settings.agent_photo_batch_size END,
    agent_multimedia_enabled=CASE WHEN p_config ? 'multimedia' THEN excluded.agent_multimedia_enabled ELSE omni_settings.agent_multimedia_enabled END;
  IF p_config ? 'multimedia' AND NOT (p_config->>'multimedia')::boolean THEN
    UPDATE omni_agent_media_workers SET last_seen_at='-infinity' WHERE owner_uid=own;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,auth.uid(),'agent_training_updated',NULL);
  RETURN '{"ok":true}'::jsonb;
END $$;
