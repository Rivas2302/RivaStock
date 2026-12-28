-- Route Codex conversations through the model and share photos only when requested or browsing.
BEGIN;

CREATE OR REPLACE FUNCTION public.omni_agent_should_share_images(p_text text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE q text := omni_agent_normalize(left(coalesce(p_text,''),1500));
BEGIN
  IF q='' THEN RETURN false; END IF;
  IF q ~ '\m(no|sin|evita|evitar)\M.*\m(foto|fotos|imagen|imagenes)\M' THEN RETURN false; END IF;
  IF q ~ '\m(foto|fotos|imagen|imagenes)\M' AND
     (q ~ '\m(pasa|pasame|pasas|manda|mandame|mandas|envia|enviame|envias|ver|mostra|mostrame|mostrar|tenes|tienen|quiero)\M'
       OR q ~ '^(foto|fotos|imagen|imagenes)( por favor)?$') THEN RETURN true; END IF;
  IF q ~ '\m(comprar|compra|llevo|reservar|reserva|domicilio|direccion|envio|entrega|pedido|mandar|mandame|enviar|enviame)\M' THEN RETURN false; END IF;
  RETURN q ~ '\m(mostrame|mostrar|mostra|opciones|catalogo|recomendame|mas|otros|otras)\M'
    OR (q ~ '\m(que|cuales)\M' AND q ~ '\m(tenes|tienen|hay|venden)\M')
    OR q ~ '\mquiero ver\M';
END;
$$;
REVOKE ALL ON FUNCTION public.omni_agent_should_share_images(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_should_share_images(text) TO service_role;

CREATE OR REPLACE FUNCTION public.omni_agent_apply_fast()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text; result jsonb;
BEGIN
  -- Codex owns conversational turns, including product selection and delivery intent.
  IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND agent_text_model IN ('codex-luna','codex-sol','codex-astra')) THEN RETURN NEW; END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.omni_auto_prepare(p_owner uuid)
 RETURNS TABLE(outbox_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE candidate record; s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; p jsonb; n integer; pid uuid; price numeric; photo text; caption text; codex boolean;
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
      INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id,auto_image_order)
        VALUES(p_owner,c.id,s.id,btrim(s.answer),s.id,CASE WHEN codex THEN 0 ELSE NULL END) ON CONFLICT(owner_uid,request_key) DO NOTHING;
      IF FOUND AND EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock AND agent_share_images)
        AND jsonb_typeof(s.sources->'products')='array'
        AND (NOT codex OR public.omni_agent_should_share_images((
          SELECT m.body FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=c.id
            AND m.direction='incoming' AND m.status<>'deleted' AND m.body IS NOT NULL
          ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1
        ))) THEN
        n:=CASE WHEN codex THEN 1 ELSE 0 END;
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
COMMIT;
