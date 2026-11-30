BEGIN;

ALTER TABLE public.super_offer_batches
  DROP CONSTRAINT IF EXISTS super_offer_batches_notice_color_check,
  ADD CONSTRAINT super_offer_batches_notice_color_check
    CHECK (
      notice_color IN ('red', 'orange', 'violet', 'blue')
      OR notice_color ~ '^#[0-9A-Fa-f]{6}$'
    );

CREATE OR REPLACE FUNCTION public.save_super_offer_batch(
  p_batch_id uuid,
  p_selection_mode text,
  p_extra_percent numeric,
  p_shipping_mode text,
  p_shipping_value numeric,
  p_ends_at timestamptz,
  p_notice_color text,
  p_product_ids uuid[] DEFAULT ARRAY[]::uuid[],
  p_allow_branded_product_ids uuid[] DEFAULT ARRAY[]::uuid[],
  p_open boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner uuid := public.get_owner_uid(auth.uid());
  v_list public.price_lists;
  v_config public.catalog_config;
  v_batch public.super_offer_batches;
BEGIN
  PERFORM public.super_offer_require_owner(v_owner);
  IF p_selection_mode NOT IN ('all', 'selected') OR p_shipping_mode NOT IN ('fixed', 'percent')
     OR p_notice_color IS NULL
     OR NOT (p_notice_color IN ('red', 'orange', 'violet', 'blue') OR p_notice_color ~ '^#[0-9A-Fa-f]{6}$')
     OR p_extra_percent NOT BETWEEN 0 AND 500 OR p_shipping_value < 0
     OR (p_shipping_mode = 'percent' AND p_shipping_value > 100)
     OR p_ends_at <= now() OR p_ends_at > now() + interval '1 year' THEN
    RAISE EXCEPTION 'Revisá los valores de la tanda';
  END IF;
  IF p_selection_mode = 'selected' AND COALESCE(cardinality(p_product_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Elegí al menos un producto';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_owner::text));
  UPDATE public.super_offer_batches
    SET status = 'closed', closed_at = COALESCE(closed_at, now()), updated_at = now()
    WHERE user_id = v_owner AND status = 'open' AND ends_at <= now();

  SELECT * INTO v_list FROM public.price_lists
    WHERE user_id = v_owner AND kind = 'reseller' AND public_enabled LIMIT 1;
  SELECT * INTO v_config FROM public.catalog_config
    WHERE user_id = v_owner AND enabled LIMIT 1;
  IF v_list.id IS NULL OR v_config.id IS NULL THEN
    RAISE EXCEPTION 'Publicá el catálogo y la lista de Revendedores antes de abrir una tanda';
  END IF;

  IF p_batch_id IS NULL THEN
    INSERT INTO public.super_offer_batches (
      user_id, catalog_config_id, price_list_id, selection_mode, extra_percent,
      shipping_mode, shipping_value, ends_at, notice_color, status, opened_at
    ) VALUES (
      v_owner, v_config.id, v_list.id, p_selection_mode, p_extra_percent,
      p_shipping_mode, p_shipping_value, p_ends_at, p_notice_color,
      CASE WHEN p_open THEN 'open' ELSE 'draft' END,
      CASE WHEN p_open THEN now() ELSE NULL END
    ) RETURNING * INTO v_batch;
  ELSE
    UPDATE public.super_offer_batches
    SET catalog_config_id = v_config.id,
        price_list_id = v_list.id,
        selection_mode = p_selection_mode,
        extra_percent = p_extra_percent,
        shipping_mode = p_shipping_mode,
        shipping_value = p_shipping_value,
        ends_at = p_ends_at,
        notice_color = p_notice_color,
        status = CASE WHEN p_open THEN 'open' ELSE status END,
        opened_at = CASE WHEN p_open THEN COALESCE(opened_at, now()) ELSE opened_at END,
        closed_at = CASE WHEN p_open THEN NULL ELSE closed_at END,
        updated_at = now()
    WHERE id = p_batch_id AND user_id = v_owner
    RETURNING * INTO v_batch;
    IF v_batch.id IS NULL THEN RAISE EXCEPTION 'No encontramos esa tanda'; END IF;
  END IF;

  DELETE FROM public.super_offer_batch_items WHERE batch_id = v_batch.id AND user_id = v_owner;
  IF p_selection_mode = 'selected' THEN
    IF EXISTS (
      SELECT 1 FROM unnest(COALESCE(p_product_ids, ARRAY[]::uuid[])) chosen(id)
      LEFT JOIN public.price_list_items pli ON pli.price_list_id = v_list.id AND pli.product_id = chosen.id
      LEFT JOIN public.products p ON p.id = chosen.id AND p.user_id = v_owner
      WHERE pli.product_id IS NULL OR p.id IS NULL
        OR round(CASE WHEN pli.pricing_mode = 'fixed' THEN GREATEST(pli.fixed_price, 0)
          WHEN pli.pricing_mode = 'discount' THEN GREATEST(p.sale_price, 0) * (1 - pli.discount_percent / 100)
          ELSE GREATEST(p.sale_price, 0) * (1 - v_list.default_discount_percent / 100) END) <= 0
        OR (COALESCE(cardinality(p.images), 0) = 0 AND NULLIF(btrim(p.image_url), '') IS NULL)
    ) THEN RAISE EXCEPTION 'La selección contiene productos sin precio o foto'; END IF;
    INSERT INTO public.super_offer_batch_items(batch_id, user_id, product_id, allow_branded_photo)
    SELECT v_batch.id, v_owner, chosen.id, chosen.id = ANY(COALESCE(p_allow_branded_product_ids, ARRAY[]::uuid[]))
    FROM unnest(COALESCE(p_product_ids, ARRAY[]::uuid[])) chosen(id);
  ELSE
    IF EXISTS (
      SELECT 1 FROM unnest(COALESCE(p_allow_branded_product_ids, ARRAY[]::uuid[])) chosen(id)
      LEFT JOIN public.price_list_items pli ON pli.price_list_id = v_list.id AND pli.product_id = chosen.id
      LEFT JOIN public.products p ON p.id = chosen.id AND p.user_id = v_owner
      WHERE pli.product_id IS NULL OR p.id IS NULL OR COALESCE(p.custom_fields->>'supplierPhotoBrandFlag', 'false') <> 'true'
        OR round(CASE WHEN pli.pricing_mode = 'fixed' THEN GREATEST(pli.fixed_price, 0)
          WHEN pli.pricing_mode = 'discount' THEN GREATEST(p.sale_price, 0) * (1 - pli.discount_percent / 100)
          ELSE GREATEST(p.sale_price, 0) * (1 - v_list.default_discount_percent / 100) END) <= 0
        OR (COALESCE(cardinality(p.images), 0) = 0 AND NULLIF(btrim(p.image_url), '') IS NULL)
    ) THEN RAISE EXCEPTION 'La selección de fotos marcadas no es válida'; END IF;
    INSERT INTO public.super_offer_batch_items(batch_id, user_id, product_id, allow_branded_photo)
    SELECT v_batch.id, v_owner, chosen.id, true
    FROM unnest(COALESCE(p_allow_branded_product_ids, ARRAY[]::uuid[])) chosen(id);
  END IF;

  RETURN jsonb_build_object('id', v_batch.id, 'status', v_batch.status, 'endsAt', v_batch.ends_at);
END;
$$;

COMMIT;
