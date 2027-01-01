-- Resolve conversational product interest and short acceptances before catalog lookup.
-- The existing lookup still owns tenant, stock, price and photo validation.
CREATE FUNCTION public.omni_conversational_stock_question(p_owner uuid, p_question text, p_conversation uuid)
RETURNS text LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  q text := public.omni_agent_normalize(left(coalesce(p_question,''),1500));
  previous_in text;
  previous_out text;
  previous_direction text;
  previous_status text;
  previous_at timestamptz;
  current_at timestamptz;
  interest_pattern constant text := '^(hola |buenas )?me (interesa|interesan|interesaria|interesarian) ';
BEGIN
  IF q ~ interest_pattern THEN
    RETURN 'quiero ver ' || regexp_replace(q,interest_pattern,'');
  END IF;
  IF p_conversation IS NULL OR q !~ '^(si|dale|ok|bueno|mostrame|dale mostrame|si mostrame|ok mostrame)( por (favor|fa))?$' THEN
    RETURN NULL;
  END IF;
  -- Require the actual latest incoming message and the immediately preceding
  -- delivered offer. Never infer a product from an unrelated or stale turn.
  SELECT m.occurred_at INTO current_at FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='incoming'
      AND m.status<>'deleted' AND public.omni_agent_normalize(m.body)=q
      AND m.occurred_at>now()-interval '24 hours'
      AND NOT EXISTS (SELECT 1 FROM omni_messages newer WHERE newer.owner_uid=p_owner
        AND newer.conversation_id=p_conversation AND newer.direction='incoming' AND newer.status<>'deleted'
        AND (newer.occurred_at,newer.id)>(m.occurred_at,m.id))
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF current_at IS NULL THEN RETURN NULL; END IF;
  SELECT public.omni_agent_normalize(m.body),m.occurred_at,m.direction,m.status
    INTO previous_out,previous_at,previous_direction,previous_status
    FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation
      AND m.status<>'deleted' AND m.occurred_at<current_at
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF previous_direction IS DISTINCT FROM 'outgoing' OR previous_status NOT IN ('sent','delivered','read')
    OR previous_out IS NULL OR previous_out !~ '\m(te muestro|te puedo mostrar|queres (que te muestre|ver)|te (paso|mando|envio) (fotos|imagenes))\M'
    OR previous_out ~ '\m(no puedo|no tengo|sin fotos|sin imagenes)\M' THEN RETURN NULL; END IF;
  SELECT public.omni_agent_normalize(m.body) INTO previous_in FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='incoming'
      AND m.status<>'deleted' AND m.body IS NOT NULL AND m.occurred_at<previous_at
      AND m.occurred_at>now()-interval '24 hours'
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF previous_in IS NULL THEN RETURN NULL; END IF;
  IF previous_in ~ interest_pattern THEN
    RETURN 'quiero ver fotos ' || regexp_replace(previous_in,interest_pattern,'');
  END IF;
  IF previous_in ~ '\m(quiero|busco|necesito|tenes|tienen|mostrame|mostrar|ver|foto|fotos|imagen|imagenes)\M' THEN
    RETURN left('quiero ver fotos ' || previous_in,1500);
  END IF;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.omni_conversational_stock_question(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_conversational_stock_question(uuid,text,uuid) TO service_role;

-- A short acceptance can authorize photos only after a delivered offer.
CREATE FUNCTION public.omni_conversational_photo_acceptance(p_owner uuid, p_conversation uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE q text;
BEGIN
  SELECT public.omni_agent_normalize(m.body) INTO q FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='incoming'
      AND m.status<>'deleted' AND m.body IS NOT NULL ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  RETURN coalesce(q ~ '^(si|dale|ok|bueno|mostrame|dale mostrame|si mostrame|ok mostrame)( por (favor|fa))?$',false)
    AND public.omni_conversational_stock_question(p_owner,q,p_conversation) IS NOT NULL;
END $function$;
REVOKE ALL ON FUNCTION public.omni_conversational_photo_acceptance(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_conversational_photo_acceptance(uuid,uuid) TO service_role;

ALTER FUNCTION public.ai_omni_stock_page(uuid,text,uuid) RENAME TO ai_omni_stock_page_before_conversation;
CREATE FUNCTION public.ai_omni_stock_page(p_owner uuid, p_question text, p_conversation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE search_question text;
BEGIN
  search_question:=public.omni_conversational_stock_question(p_owner,p_question,p_conversation);
  RETURN public.ai_omni_stock_page_before_conversation(p_owner,coalesce(search_question,p_question),p_conversation);
END $function$;
REVOKE ALL ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) TO service_role;

-- Preserve the existing delivery checks and include context-confirmed photo acceptances.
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
      photo_target:=CASE WHEN codex THEN omni_photo_followup_target(p_owner,c.id,s.sources->'products') END;
      INSERT INTO omni_outbox(owner_uid,conversation_id,request_key,body,auto_suggestion_id,auto_image_order)
        VALUES(p_owner,c.id,s.id,btrim(s.answer),s.id,CASE WHEN codex THEN 0 ELSE NULL END) ON CONFLICT(owner_uid,request_key) DO NOTHING;
      IF FOUND AND EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock AND agent_share_images)
        AND jsonb_typeof(s.sources->'products')='array'
        AND (NOT codex OR photo_target IS NOT NULL OR public.omni_conversational_photo_acceptance(p_owner,c.id) OR public.omni_agent_should_share_images((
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
END $function$

