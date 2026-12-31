BEGIN;

-- Keep the existing permission, memory and Skill flow while adding stable IDs
-- to each public product and sellable product variant in the Bridge context.
ALTER FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb)
  RENAME TO omni_suggestion_context_before_catalog_price_identity;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_before_catalog_price_identity(uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; products jsonb:='[]'::jsonb;
BEGIN
  IF coalesce(p_payload->>'catalog_protocol','')<>'1' THEN
    RAISE EXCEPTION 'Actualizá el Bridge para validar el catálogo';
  END IF;
  result:=omni_suggestion_context_before_catalog_price_identity(p_owner,p_worker,p_id,p_payload);
  IF result IS NULL THEN RETURN NULL; END IF;
  IF jsonb_typeof(result->'products') IS DISTINCT FROM 'array' THEN
    RETURN result||jsonb_build_object('catalog_price_identity',true);
  END IF;

  SELECT coalesce(jsonb_agg(
    CASE WHEN matched.id IS NULL THEN (item-'id'-'variant'-'price')||jsonb_build_object('price',NULL)
      ELSE (item-'variant')||jsonb_build_object('id',matched.id,'name',left(matched.name,140),
        'price',CASE WHEN jsonb_typeof(item->'price')='number' AND matched.sale_price>=0 THEN matched.sale_price END)
        ||CASE WHEN matched.variant IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('variant',matched.variant) END
    END ORDER BY source.ordinality),'[]'::jsonb)
    INTO products
    FROM jsonb_array_elements(result->'products') WITH ORDINALITY AS source(item,ordinality)
    LEFT JOIN LATERAL (
      SELECT p.id,p.name,p.sale_price,public.public_product_variant(p.custom_fields) AS variant
      FROM public.products p
      WHERE p.user_id=p_owner AND (
        (p.id::text=lower(source.item->>'id') AND source.item->>'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
        OR ((source.item->>'id' IS NULL OR source.item->>'id'='')
          AND lower(btrim(p.name))=lower(btrim(source.item->>'name'))
          AND (SELECT count(*) FROM public.products same
            WHERE same.user_id=p_owner AND lower(btrim(same.name))=lower(btrim(source.item->>'name')))=1)
      )
      LIMIT 1
    ) AS matched ON true;

  UPDATE public.omni_suggestions SET sources=coalesce(sources,'{}'::jsonb)
    ||jsonb_build_object('products',products,'catalog_price_identity',true)
    WHERE owner_uid=p_owner AND id=p_id AND worker_id=p_worker AND status='processing';
  RETURN result||jsonb_build_object('products',products,'catalog_price_identity',true);
END $$;

REVOKE ALL ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;

-- Recheck the catalog snapshot before accepting a response and before dispatch.
-- Locks last until the transaction ends. The external provider remains outside it.
CREATE FUNCTION public.ai_catalog_snapshot_current(p_owner uuid,p_sources jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE item jsonb; p public.products%ROWTYPE; full_stock boolean;
BEGIN
  IF p_sources->>'catalog_price_identity' IS DISTINCT FROM 'true' THEN RETURN true; END IF;
  IF jsonb_typeof(p_sources->'products') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  SELECT coalesce(agent_full_stock,false) INTO full_stock FROM omni_settings WHERE owner_uid=p_owner;
  full_stock:=coalesce(full_stock,false);
  FOR item IN SELECT value FROM jsonb_array_elements(p_sources->'products') LOOP
    IF item->>'id' IS NULL THEN
      IF jsonb_typeof(item->'price') IS DISTINCT FROM 'null' THEN RETURN false; END IF;
      CONTINUE;
    END IF;
    SELECT * INTO p FROM products WHERE user_id=p_owner AND id::text=lower(item->>'id') FOR SHARE;
    IF NOT FOUND OR left(p.name,140) IS DISTINCT FROM item->>'name'
      OR public.public_product_variant(p.custom_fields) IS DISTINCT FROM item->'variant' THEN RETURN false; END IF;
    IF full_stock THEN
      IF coalesce(p.catalog_only,false) OR p.stock<=0 THEN RETURN false; END IF;
    ELSIF NOT EXISTS(SELECT 1 FROM catalog_config cfg WHERE cfg.user_id=p_owner AND cfg.enabled
      AND p.show_in_catalog AND NOT coalesce(p.catalog_only,false) AND (cfg.show_out_of_stock OR p.stock>0)
      AND (jsonb_typeof(item->'price') IS DISTINCT FROM 'number' OR cfg.show_prices)) THEN RETURN false;
    END IF;
    IF item ? 'availability' AND item->>'availability' IS DISTINCT FROM
      (CASE WHEN p.stock>0 THEN 'in_stock' ELSE 'out_of_stock' END) THEN RETURN false; END IF;
    IF jsonb_typeof(item->'price')='number' AND
      (item->>'price')::numeric IS DISTINCT FROM p.sale_price THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ai_catalog_snapshot_current(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.ai_catalog_suggestion_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  -- The SQL fast path prepares catalog answers directly from pending suggestions.
  -- Attach the same variant snapshot so dispatch revalidates those answers too.
  IF NEW.status='ready' AND OLD.status='pending'
    AND jsonb_typeof(NEW.sources->'products')='array' THEN
    NEW.sources:=NEW.sources||jsonb_build_object('catalog_price_identity',true,'products',coalesce((
      SELECT jsonb_agg((e.item-'variant')||CASE WHEN public.public_product_variant(p.custom_fields) IS NULL
        THEN '{}'::jsonb ELSE jsonb_build_object('variant',public.public_product_variant(p.custom_fields)) END ORDER BY e.n)
      FROM jsonb_array_elements(NEW.sources->'products') WITH ORDINALITY e(item,n)
      LEFT JOIN products p ON p.user_id=NEW.owner_uid AND p.id::text=lower(e.item->>'id')
    ),'[]'::jsonb));
  END IF;
  IF NEW.status='ready' AND OLD.status IN ('pending','processing')
    AND NOT ai_catalog_snapshot_current(NEW.owner_uid,NEW.sources) THEN
    NEW.status:='pending'; NEW.answer:=NULL; NEW.worker_id:=NULL; NEW.lease_until:=NULL;
    NEW.available_at:=now()+interval '2 seconds';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ai_catalog_suggestion_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER ai_catalog_suggestion_guard BEFORE UPDATE OF status ON public.omni_suggestions
  FOR EACH ROW EXECUTE FUNCTION public.ai_catalog_suggestion_guard();

ALTER FUNCTION public.omni_outbox_claim(uuid,uuid) RENAME TO omni_outbox_claim_before_catalog_identity;
REVOKE ALL ON FUNCTION public.omni_outbox_claim_before_catalog_identity(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_outbox_claim(p_owner uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o omni_outbox%ROWTYPE; s omni_suggestions%ROWTYPE;
BEGIN
  SELECT * INTO o FROM omni_outbox WHERE owner_uid=p_owner AND id=p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM omni_conversations WHERE owner_uid=p_owner AND id=o.conversation_id FOR UPDATE;
  SELECT * INTO o FROM omni_outbox WHERE owner_uid=p_owner AND id=p_id FOR UPDATE;
  IF o.auto_suggestion_id IS NOT NULL AND o.status IN ('pending','retry') THEN
    SELECT * INTO s FROM omni_suggestions WHERE owner_uid=p_owner AND id=o.auto_suggestion_id;
    IF FOUND AND NOT ai_catalog_snapshot_current(p_owner,s.sources) THEN
      UPDATE omni_outbox SET status='cancelled',error_code='catalog_changed' WHERE id=o.id;
      UPDATE omni_suggestions SET status='invalid',answer=NULL,worker_id=NULL,lease_until=NULL WHERE id=s.id;
      RETURN NULL;
    END IF;
  END IF;
  RETURN omni_outbox_claim_before_catalog_identity(p_owner,p_id);
END $$;
REVOKE ALL ON FUNCTION public.omni_outbox_claim(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_outbox_claim(uuid,uuid) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
