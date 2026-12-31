BEGIN;

-- Resolve only an immediately accepted, explicit photo offer to a unique current
-- catalog ID. The outbox still checks sharing permissions and the actual photo.
CREATE OR REPLACE FUNCTION public.omni_photo_followup_target(p_owner uuid,p_conversation uuid,p_products jsonb)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE latest record; prior record; q text; offer text; requested text; item jsonb;
  product record; label text; model text; tail text; variant text; found_id uuid; matches integer:=0;
BEGIN
  IF jsonb_typeof(p_products) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
  SELECT m.* INTO latest FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.status<>'deleted'
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF NOT FOUND OR latest.direction<>'incoming' OR latest.status<>'received'
    OR latest.occurred_at<now()-interval '24 hours' THEN RETURN NULL; END IF;
  SELECT m.* INTO prior FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.status<>'deleted'
      AND (m.occurred_at,m.id)<(latest.occurred_at,latest.id)
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF NOT FOUND OR prior.direction<>'outgoing' OR prior.status NOT IN ('sent','delivered','read')
    OR prior.occurred_at<now()-interval '24 hours' OR length(coalesce(prior.body,''))>=700
    OR length(coalesce(prior.body,''))-length(replace(coalesce(prior.body,''),'?',''))<>1
    OR right(rtrim(coalesce(prior.body,'')),1)<>'?' THEN RETURN NULL; END IF;
  q:=omni_agent_normalize(latest.body); offer:=omni_agent_normalize(prior.body);
  IF offer !~ '^(queres (que te (mande|pase|envie) )?|te (mando|paso|envio) )(una |la )?(foto|imagen)\M'
    OR offer ~ '\m(no|o|envio a|entrega|domicilio|direccion|retiro|precio|comprar|reservar)\M' THEN RETURN NULL; END IF;
  IF q ~ '^(si|dale|ok|bueno)( por favor)?$' THEN requested:=NULL;
  ELSIF q ~ '^((si|dale) )?(mandame|pasame|enviame) (el |la )?[a-z0-9]+( [a-z0-9]+){0,4}$' THEN
    requested:=regexp_replace(q,'^((si|dale) )?(mandame|pasame|enviame) (el |la )?','');
    requested:=regexp_replace(requested,' por favor$','');
    IF requested='' OR position(' '||requested||' ' in ' '||offer||' ')=0 THEN RETURN NULL; END IF;
  ELSE RETURN NULL; END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_products) LOOP
    IF coalesce(item->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR coalesce(item->>'price','') !~ '^[0-9]+(\.[0-9]+)?$' THEN CONTINUE; END IF;
    SELECT p.id,p.name,p.custom_fields INTO product FROM products p
      WHERE p.user_id=p_owner AND p.id=(item->>'id')::uuid AND p.stock>0
        AND NOT coalesce(p.catalog_only,false) AND p.sale_price=(item->>'price')::numeric;
    IF NOT FOUND THEN CONTINUE; END IF;
    label:=omni_agent_normalize(product.name);
    variant:=omni_agent_normalize(product.custom_fields->>'__rivastockVariantValue');
    IF variant<>'' AND position(' '||variant||' ' in ' '||label||' ')=0 THEN label:=label||' '||variant; END IF;
    -- Permit an omitted category prefix, while retaining the model and all
    -- following variant words. An ambiguous match never selects a photo.
    model:=substring(label from '\m[a-z]+[0-9][a-z0-9]*\M');
    tail:=CASE WHEN model IS NULL THEN label ELSE substr(label,position(model in label)) END;
    IF length(tail)<3 OR position(' '||tail||' ' in ' '||offer||' ')=0
      OR (requested IS NOT NULL AND position(' '||requested||' ' in ' '||label||' ')=0) THEN CONTINUE; END IF;
    IF found_id IS DISTINCT FROM product.id THEN matches:=matches+1; found_id:=product.id; END IF;
  END LOOP;
  RETURN CASE WHEN matches=1 THEN found_id ELSE NULL END;
END $$;
REVOKE ALL ON FUNCTION public.omni_photo_followup_target(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_photo_followup_target(uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.omni_auto_prepare(p_owner uuid)
 RETURNS TABLE(outbox_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE candidate record; s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; p jsonb; n integer; pid uuid; price numeric; photo text; caption text; codex boolean; photo_target uuid;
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
        AND (NOT codex OR photo_target IS NOT NULL OR public.omni_agent_should_share_images((
          SELECT m.body FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=c.id
            AND m.direction='incoming' AND m.status<>'deleted' AND m.body IS NOT NULL
          ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1
        ))) THEN
        n:=CASE WHEN codex THEN 1 ELSE 0 END;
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
