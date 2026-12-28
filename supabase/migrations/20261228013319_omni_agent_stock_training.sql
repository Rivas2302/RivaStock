-- Omnichannel: direct stock answers and product photos
ALTER TABLE public.omni_settings
  ADD COLUMN agent_full_stock boolean NOT NULL DEFAULT false,
  ADD COLUMN agent_share_images boolean NOT NULL DEFAULT false,
  ADD COLUMN agent_greeting text NOT NULL DEFAULT '¡Hola! ¿En qué te puedo ayudar?',
  ADD COLUMN agent_fallback text NOT NULL DEFAULT '¿Podés contarme un poco más sobre lo que necesitás?',
  ADD COLUMN agent_faq jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.omni_outbox
  ADD COLUMN auto_product_id uuid,
  ADD COLUMN auto_product_price numeric,
  ADD COLUMN auto_image_order integer;
CREATE UNIQUE INDEX omni_auto_image_order_unique ON public.omni_outbox(auto_suggestion_id,auto_image_order)
  WHERE auto_image_order IS NOT NULL;

CREATE FUNCTION public.omni_agent_normalize(p_text text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT btrim(regexp_replace(lower(public.kb_unaccent(coalesce(p_text,''))),'[^[:alnum:]]+',' ','g'))
$$;
CREATE FUNCTION public.omni_agent_settings(p_config jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid := omni_owner_for('admin'); f jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF jsonb_typeof(p_config) IS DISTINCT FROM 'object'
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
  INSERT INTO omni_settings(owner_uid,agent_full_stock,agent_share_images,agent_greeting,agent_fallback,agent_faq)
    VALUES(own,(p_config->>'fullStock')::boolean,(p_config->>'shareImages')::boolean,btrim(p_config->>'greeting'),btrim(p_config->>'fallback'),p_config->'faq')
  ON CONFLICT(owner_uid) DO UPDATE SET agent_full_stock=excluded.agent_full_stock,
    agent_share_images=excluded.agent_share_images,agent_greeting=excluded.agent_greeting,
    agent_fallback=excluded.agent_fallback,agent_faq=excluded.agent_faq;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,auth.uid(),'agent_training_updated',NULL);
  RETURN '{"ok":true}'::jsonb;
END $$;

CREATE FUNCTION public.omni_agent_price(p_price numeric) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT regexp_replace(replace(replace(replace(to_char(p_price,'FM999,999,999,990.00'),',','#'),'.',','),'#','.'),',00$','')
$$;
CREATE FUNCTION public.omni_agent_fast_answer(p_owner uuid,p_question text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cfg omni_settings%ROWTYPE; q text; f jsonb; products jsonb; answer text; is_cheap boolean;
BEGIN
  SELECT * INTO cfg FROM omni_settings WHERE owner_uid=p_owner;
  IF NOT FOUND THEN RETURN NULL; END IF;
  q := omni_agent_normalize(left(p_question,1500));
  IF q='' THEN RETURN NULL; END IF;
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
    SELECT DISTINCT CASE WHEN length(w)>=5 AND right(w,1)='s' THEN left(w,length(w)-1) ELSE w END w
    FROM regexp_split_to_table(q,' +') w
    WHERE length(w)>=3 AND w NOT IN ('hola','buenas','buenos','dias','tardes','noches','necesito','busco','quiero','tenes','tienen','venden','precio','precios','cuanto','cuesta','cuestan','sale','salen','barato','barata','baratos','baratas','economico','economica','disponible','disponibles','stock','opciones','foto','fotos','imagen','imagenes','mostrame','mostrar','mostra','ver','para','por','favor','con','una','uno','del','los','las','que','mas','algo','tengo','tendras','puedes','podes','podrias','sobre','me','de','el','la','un','en','es','son')
  ), scored AS (
    SELECT p.*, (SELECT count(*) FROM terms t WHERE EXISTS (
      SELECT 1 FROM regexp_split_to_table(omni_agent_normalize(coalesce(p.name,'')||' '||coalesce(p.category,'')),' +') pw
      WHERE (CASE WHEN length(pw)>=5 AND right(pw,1)='s' THEN left(pw,length(pw)-1) ELSE pw END)=t.w
    )) AS score,
    NOT EXISTS (SELECT 1 FROM terms t WHERE t.w ~ '[a-z].*[0-9]|[0-9].*[a-z]' AND NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(omni_agent_normalize(coalesce(p.name,'')),' +') pw WHERE pw=t.w
    )) AS model_ok
    FROM products p WHERE p.user_id=p_owner AND p.stock>0 AND NOT coalesce(p.catalog_only,false)
      AND p.sale_price>0 AND p.name IS NOT NULL
  ), chosen AS (
    SELECT * FROM scored WHERE score>0 AND model_ok
    ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id LIMIT 3
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',left(name,140),'price',sale_price,
    'availability','in_stock','imageUrl',(
      SELECT u FROM unnest(array_prepend(image_url,coalesce(images,'{}'::text[]))) WITH ORDINALITY AS im(u,n)
      WHERE u ~ '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/' AND length(u)<=1500 ORDER BY n LIMIT 1
    )) ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id),'[]'::jsonb)
    INTO products FROM chosen;
  IF jsonb_array_length(products)=0 THEN RETURN NULL; END IF;
  SELECT 'Te puedo ofrecer estas opciones:'||E'\n'||string_agg('• '||(v->>'name')||' · $ '||
    omni_agent_price((v->>'price')::numeric)||' (disponible)',E'\n' ORDER BY n)||E'\n¿Querés más detalles?'
    INTO answer FROM jsonb_array_elements(products) WITH ORDINALITY a(v,n);
  RETURN jsonb_build_object('answer',left(answer,1000),'products',products);
END $$;

CREATE FUNCTION public.omni_agent_preview(p_question text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid := omni_owner_for('admin');
BEGIN
  IF own IS NULL OR length(btrim(coalesce(p_question,''))) NOT BETWEEN 2 AND 1500 THEN RAISE EXCEPTION 'Sin permiso o pregunta inválida'; END IF;
  RETURN coalesce(omni_agent_fast_answer(own,p_question),
    jsonb_build_object('answer',NULL,'products','[]'::jsonb));
END $$;

CREATE FUNCTION public.omni_agent_apply_fast() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q text; result jsonb;
BEGIN
  IF NEW.status <> 'pending' OR NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND auto_reply_enabled AND suggestions_enabled AND agent_full_stock) THEN RETURN NEW; END IF;
  SELECT left(string_agg(body,E'\n' ORDER BY occurred_at,id),1500) INTO q FROM (
    SELECT m.body,m.occurred_at,m.id FROM omni_messages m WHERE m.conversation_id=NEW.conversation_id
      AND m.direction='incoming' AND m.status<>'deleted' AND m.body IS NOT NULL
      AND m.occurred_at>coalesce((SELECT max(o.occurred_at) FROM omni_messages o WHERE o.conversation_id=NEW.conversation_id AND o.direction='outgoing'),'-infinity'::timestamptz)
      AND m.occurred_at>=(SELECT max(i.occurred_at)-interval '10 minutes' FROM omni_messages i WHERE i.conversation_id=NEW.conversation_id AND i.direction='incoming')
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 5
  ) recent;
  result := omni_agent_fast_answer(NEW.owner_uid,q);
  IF result IS NOT NULL THEN
    UPDATE omni_suggestions SET status='ready',answer=result->>'answer',available_at=now()+interval '1 second',
      sources=jsonb_build_object('documents','[]'::jsonb,'products',result->'products') WHERE id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_agent_apply_fast AFTER INSERT ON public.omni_suggestions FOR EACH ROW EXECUTE FUNCTION public.omni_agent_apply_fast();

CREATE FUNCTION public.omni_agent_photo(p_owner uuid,p_product uuid,p_price numeric) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT (SELECT u FROM unnest(array_prepend(p.image_url,coalesce(p.images,'{}'::text[]))) WITH ORDINALITY AS im(u,n)
    WHERE u ~ '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/' AND length(u)<=1500 ORDER BY n LIMIT 1)
  FROM products p JOIN omni_settings cfg ON cfg.owner_uid=p.user_id
  WHERE p.user_id=p_owner AND p.id=p_product AND p.stock>0 AND NOT coalesce(p.catalog_only,false)
    AND p.sale_price=p_price AND cfg.agent_full_stock AND cfg.agent_share_images
$$;
-- Keep one parent per suggestion and one ordered entry per photo.
DROP INDEX public.omni_outbox_auto_suggestion_uidx;
CREATE UNIQUE INDEX omni_outbox_auto_suggestion_uidx ON public.omni_outbox(owner_uid,auto_suggestion_id)
  WHERE auto_suggestion_id IS NOT NULL AND coalesce(auto_image_order,0)=0;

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
        FOR p IN SELECT value FROM jsonb_array_elements(s.sources->'products') LIMIT 3 LOOP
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
CREATE OR REPLACE FUNCTION public.omni_outbox_claim(p_owner uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o omni_outbox%ROWTYPE; c omni_conversations%ROWTYPE; a omni_connections%ROWTYPE;
BEGIN
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM omni_conversations WHERE id = o.conversation_id AND owner_uid = p_owner FOR UPDATE;
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner FOR UPDATE;
  UPDATE omni_outbox SET status = 'uncertain', error_code = 'lease_expired', lease_until = NULL
    WHERE conversation_id = c.id AND status = 'sending' AND lease_until < now();
  SELECT * INTO o FROM omni_outbox WHERE id = p_id;
  IF o.status NOT IN ('pending','retry') OR o.available_at > now() THEN RETURN NULL; END IF;
  IF o.auto_suggestion_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM omni_suggestions s JOIN omni_settings cfg ON cfg.owner_uid = s.owner_uid
    WHERE s.id = o.auto_suggestion_id AND s.owner_uid = p_owner AND s.conversation_id = c.id
      AND s.version = c.version AND s.status = 'ready' AND cfg.auto_reply_enabled AND cfg.suggestions_enabled
      AND c.control = 'suggest' AND s.created_at >= cfg.auto_reply_since
  ) THEN
    UPDATE omni_outbox SET status = 'cancelled', error_code = 'auto_control_changed' WHERE id = o.id;
    RETURN NULL;
  END IF;
  IF o.auto_image_order IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid=p_owner AND auto_suggestion_id=o.auto_suggestion_id
      AND auto_image_order<o.auto_image_order AND status IN ('failed','cancelled')
  ) THEN UPDATE omni_outbox SET status='cancelled',error_code='previous_photo_failed' WHERE id=o.id; RETURN NULL; END IF;
  IF o.auto_image_order IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid=p_owner AND auto_suggestion_id=o.auto_suggestion_id
      AND auto_image_order<o.auto_image_order AND status<>'accepted'
  ) THEN RETURN NULL; END IF;
  IF o.auto_product_id IS NOT NULL AND omni_agent_photo(p_owner,o.auto_product_id,o.auto_product_price) IS NULL THEN
    IF o.auto_image_order=0 THEN
      UPDATE omni_outbox SET auto_product_id=NULL,auto_product_price=NULL WHERE id=o.id;
      o.auto_product_id:=NULL;
    ELSE
      UPDATE omni_outbox SET status='cancelled',error_code='product_changed' WHERE id=o.id; RETURN NULL;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM omni_outbox WHERE conversation_id = c.id AND id <> o.id AND status IN ('sending','uncertain')) THEN RETURN NULL; END IF;
  IF o.forward_group IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid = p_owner AND forward_group = o.forward_group
      AND forward_order < o.forward_order AND status IN ('failed','cancelled')
  ) THEN
    UPDATE omni_outbox SET status = 'failed', error_code = 'forward_previous_failed' WHERE id = o.id;
    RETURN NULL;
  END IF;
  IF o.forward_group IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_outbox WHERE owner_uid = p_owner AND forward_group = o.forward_group
      AND forward_order < o.forward_order AND status <> 'accepted'
  ) THEN RETURN NULL; END IF;
  SELECT * INTO a FROM omni_connections WHERE id = c.connection_id AND owner_uid = p_owner;
  IF a.status <> 'connected' OR NOT EXISTS (
    SELECT 1 FROM omni_messages WHERE conversation_id = c.id AND direction = 'incoming'
      AND status <> 'deleted' AND occurred_at > now() - interval '24 hours'
  ) THEN
    UPDATE omni_outbox SET status = 'failed', error_code = 'window_or_connection' WHERE id = o.id;
    RETURN NULL;
  END IF;
  IF o.attempts >= 5 THEN
    UPDATE omni_outbox SET status = 'failed', error_code = 'retry_limit' WHERE id = o.id;
    RETURN NULL;
  END IF;
  UPDATE omni_outbox SET status = 'sending', attempts = attempts + 1, lease_until = now() + CASE WHEN o.media_id IS NULL THEN interval '30 seconds' ELSE interval '120 seconds' END
    WHERE id = o.id;
  RETURN jsonb_build_object('id',o.id,'body',o.body,'conversationId',c.external_id,'accountId',a.account_id,'key',o.request_key,'mediaId',o.media_id,'replyTo',o.reply_to_platform_id,'replyPreview',o.reply_preview,
    'isReply',o.reply_to_external_id IS NOT NULL,'channel',a.channel,'productImageUrl',CASE WHEN o.auto_product_id IS NOT NULL THEN omni_agent_photo(p_owner,o.auto_product_id,o.auto_product_price) END);
END;
$function$;

REVOKE ALL ON FUNCTION public.omni_agent_fast_answer(uuid,text),public.omni_agent_photo(uuid,uuid,numeric),public.omni_agent_apply_fast() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_fast_answer(uuid,text),public.omni_agent_photo(uuid,uuid,numeric) TO service_role;
REVOKE ALL ON FUNCTION public.omni_agent_settings(jsonb),public.omni_agent_preview(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.omni_agent_settings(jsonb),public.omni_agent_preview(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.omni_outbox_finish(p_owner uuid, p_id uuid, p_status text, p_message text DEFAULT NULL::text, p_code text DEFAULT NULL::text, p_delay integer DEFAULT 0)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o omni_outbox%ROWTYPE;
BEGIN
  IF p_status NOT IN ('accepted','uncertain','failed','retry') THEN RAISE EXCEPTION 'Estado inválido'; END IF;
  SELECT * INTO o FROM omni_outbox WHERE id = p_id AND owner_uid = p_owner AND status = 'sending' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_status = 'accepted' AND (p_message IS NULL OR length(p_message) NOT BETWEEN 1 AND 200) THEN
    p_status := 'uncertain'; p_code := 'missing_message_id';
  END IF;
  UPDATE omni_outbox SET status = p_status, provider_message_id = p_message, error_code = left(p_code,80),
    lease_until = NULL, available_at = now() + make_interval(secs => least(greatest(p_delay,0),3600)) WHERE id = o.id;
  IF p_status = 'accepted' THEN
    INSERT INTO omni_messages(owner_uid,conversation_id,external_id,direction,body,attachments,status,occurred_at,updated_at,reply_to_external_id,reply_preview,forwarded,platform_message_id)
      VALUES(o.owner_uid,o.conversation_id,p_message,'outgoing',nullif(o.body,''),CASE WHEN o.auto_product_id IS NOT NULL THEN
        jsonb_build_array(jsonb_build_object('index',0,'type','image','productId',o.auto_product_id))
        ELSE public.omni_media_attachment(o.media_id) END,'sent',now(),now(),o.reply_to_external_id,o.reply_preview,o.forwarded,
      CASE WHEN p_message LIKE 'wamid.%' THEN p_message END)
      ON CONFLICT(conversation_id,external_id) DO UPDATE SET attachments = CASE
        WHEN jsonb_array_length(omni_messages.attachments) = 0 THEN EXCLUDED.attachments ELSE omni_messages.attachments END,
        reply_to_external_id = coalesce(omni_messages.reply_to_external_id,EXCLUDED.reply_to_external_id),
        reply_preview = coalesce(omni_messages.reply_preview,EXCLUDED.reply_preview),
        body = CASE WHEN EXCLUDED.reply_to_external_id IS NOT NULL THEN EXCLUDED.body ELSE omni_messages.body END,
        forwarded = omni_messages.forwarded OR EXCLUDED.forwarded,
        platform_message_id = coalesce(omni_messages.platform_message_id,EXCLUDED.platform_message_id);
    UPDATE omni_conversations SET last_at = greatest(last_at,now()) WHERE id = o.conversation_id;
  END IF;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(o.owner_uid,o.actor_uid,'outbox_'||p_status,o.id::text);
END;
$function$;

CREATE FUNCTION public.omni_agent_stock_context(p_owner uuid,p_question text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',left(p.name,140),'category',left(coalesce(p.category,''),100),
    'description',left(coalesce(p.description,''),600),'availability','in_stock','price',p.sale_price,
    'imageUrl',omni_agent_photo(p_owner,p.id,p.sale_price)) ORDER BY a.n),'[]'::jsonb)
  FROM jsonb_array_elements(coalesce(omni_agent_fast_answer(p_owner,'quiero '||coalesce(p_question,''))->'products','[]'::jsonb))
    WITH ORDINALITY a(v,n) JOIN products p ON p.id=(a.v->>'id')::uuid AND p.user_id=p_owner
$$;
REVOKE ALL ON FUNCTION public.omni_agent_stock_context(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_stock_context(uuid,text) TO service_role;
CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text, p_owner uuid, p_worker uuid, p_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; v_sources jsonb := '[]'; v_products jsonb := '[]';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id = p_worker AND user_id = p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND suggestions_enabled) THEN RETURN NULL; END IF;
  IF p_action = 'claim' THEN
    SELECT s1.* INTO s FROM omni_suggestions s1 JOIN omni_conversations c1 ON c1.id = s1.conversation_id
      WHERE s1.owner_uid = p_owner AND c1.control = 'suggest' AND c1.version = s1.version
        AND s1.available_at <= now() AND (s1.status = 'pending' OR (s1.status = 'processing' AND s1.lease_until < now()))
      ORDER BY s1.available_at FOR UPDATE OF s1 SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE omni_suggestions SET status = 'processing', worker_id = p_worker, lease_until = now() + interval '3 minutes' WHERE id = s.id;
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
  IF p_action = 'claim' THEN
    IF q IS NULL OR btrim(q) = '' THEN
      IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
        UPDATE omni_suggestions SET status = 'ready', answer = coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),'¿Podés contarme un poco más sobre lo que necesitás?'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
      ELSE
        UPDATE omni_suggestions SET status = 'failed', lease_until = NULL, worker_id = NULL WHERE id = s.id;
      END IF;
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('id',s.id,'question',q);
  ELSIF p_action = 'context' THEN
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
      lease_until = now() + interval '3 minutes' WHERE id = s.id;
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
