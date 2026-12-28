-- Variants remain individual products so existing sales and stock commands
-- keep their product IDs. Only the public variant descriptor is projected.
CREATE OR REPLACE FUNCTION public.public_product_variant(p_fields jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN
    (p_fields->>'__rivastockVariantGroupId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND nullif(btrim(p_fields->>'__rivastockVariantName'), '') IS NOT NULL
    AND nullif(btrim(p_fields->>'__rivastockVariantAttribute'), '') IS NOT NULL
    AND nullif(btrim(p_fields->>'__rivastockVariantValue'), '') IS NOT NULL
  THEN jsonb_build_object(
    'groupId', lower(p_fields->>'__rivastockVariantGroupId'),
    'name', btrim(p_fields->>'__rivastockVariantName'),
    'attribute', btrim(p_fields->>'__rivastockVariantAttribute'),
    'value', btrim(p_fields->>'__rivastockVariantValue')
  ) ELSE NULL END;
$$;
REVOKE ALL ON FUNCTION public.public_product_variant(jsonb) FROM PUBLIC, anon, authenticated;

CREATE UNIQUE INDEX IF NOT EXISTS products_variant_value_unique
  ON public.products (user_id, lower(custom_fields->>'__rivastockVariantGroupId'),
    lower(btrim(custom_fields->>'__rivastockVariantValue')))
  WHERE nullif(custom_fields->>'__rivastockVariantGroupId', '') IS NOT NULL
    AND nullif(btrim(custom_fields->>'__rivastockVariantValue'), '') IS NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_product_variant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v jsonb;
BEGIN
  IF NOT (coalesce(NEW.custom_fields, '{}'::jsonb) ? '__rivastockVariantGroupId') THEN
    RETURN NEW;
  END IF;
  v := public.public_product_variant(NEW.custom_fields);
  IF v IS NULL OR length(v->>'name') > 160 OR length(v->>'attribute') > 80 OR length(v->>'value') > 80 THEN
    RAISE EXCEPTION 'Los datos de la variante son inválidos';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text || ':' || (v->>'groupId'), 0));
  IF EXISTS (
    SELECT 1 FROM public.products p
    WHERE p.user_id = NEW.user_id AND p.id <> NEW.id
      AND lower(p.custom_fields->>'__rivastockVariantGroupId') = v->>'groupId'
      AND (btrim(p.custom_fields->>'__rivastockVariantName') IS DISTINCT FROM v->>'name'
        OR btrim(p.custom_fields->>'__rivastockVariantAttribute') IS DISTINCT FROM v->>'attribute')
  ) THEN
    RAISE EXCEPTION 'El nombre y el tipo deben coincidir con las demás variantes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.products p
    WHERE p.user_id = NEW.user_id AND p.id <> NEW.id
      AND lower(p.custom_fields->>'__rivastockVariantGroupId') = v->>'groupId'
      AND lower(btrim(p.custom_fields->>'__rivastockVariantValue')) = lower(v->>'value')
  ) THEN
    RAISE EXCEPTION 'Ya existe una variante con ese valor';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.validate_product_variant() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS products_validate_variant ON public.products;
CREATE TRIGGER products_validate_variant BEFORE INSERT OR UPDATE OF custom_fields
  ON public.products FOR EACH ROW EXECUTE FUNCTION public.validate_product_variant();

CREATE OR REPLACE FUNCTION public.get_public_catalog_products(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', p.id, 'name', p.name, 'categoryId', p.category_id, 'category', p.category,
      'salePrice', round(GREATEST(p.sale_price, 0)), 'stock', p.stock, 'imageUrl', p.image_url,
      'images', COALESCE(to_jsonb(p.images), '[]'::jsonb), 'description', p.description,
      'availability', CASE WHEN p.custom_fields->>'rivaCatalogSupplierImport' = 'true' THEN 'on_order'
        WHEN p.stock > 0 THEN 'in_stock' ELSE 'out_of_stock' END,
      'variant', public.public_product_variant(p.custom_fields),
      'createdAt', p.created_at
    ) ORDER BY p.created_at, p.name
  ), '[]'::jsonb)
  FROM public.catalog_config cc
  JOIN public.products p ON p.user_id = cc.user_id
  WHERE cc.slug = btrim(p_slug) AND cc.enabled AND public.business_status(cc.user_id) <> 'suspended'
    AND p.show_in_catalog
    AND (NOT p.catalog_only OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true')
    AND (cc.show_out_of_stock OR p.stock > 0 OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true');
$$;

CREATE OR REPLACE FUNCTION public.get_public_catalog_product(p_slug text, p_product_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'id', p.id, 'name', p.name, 'categoryId', p.category_id, 'category', p.category,
    'salePrice', round(GREATEST(p.sale_price, 0)), 'stock', p.stock, 'imageUrl', p.image_url,
    'images', COALESCE(to_jsonb(p.images), '[]'::jsonb), 'description', p.description,
    'availability', CASE WHEN p.custom_fields->>'rivaCatalogSupplierImport' = 'true' THEN 'on_order'
      WHEN p.stock > 0 THEN 'in_stock' ELSE 'out_of_stock' END,
    'variant', public.public_product_variant(p.custom_fields),
      'createdAt', p.created_at
  )
  FROM public.catalog_config cc
  JOIN public.products p ON p.user_id = cc.user_id
  WHERE cc.slug = btrim(p_slug) AND cc.enabled AND public.business_status(cc.user_id) <> 'suspended'
    AND p.id = p_product_id AND p.show_in_catalog
    AND (NOT p.catalog_only OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true')
    AND (cc.show_out_of_stock OR p.stock > 0 OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true')
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_public_catalog_products_page(
  p_slug text,
  p_limit integer DEFAULT 200,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_name text DEFAULT NULL,
  p_after_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  WITH settings AS (
    SELECT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 200)::integer AS page_size
  ),
  catalog AS (
    SELECT cc.user_id, cc.show_out_of_stock
    FROM public.catalog_config cc
    WHERE cc.slug = btrim(p_slug)
      AND cc.enabled
      AND public.business_status(cc.user_id) <> 'suspended'
  ),
  eligible AS MATERIALIZED (
    SELECT
      p.id,
      p.created_at,
      p.name,
      jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'categoryId', p.category_id,
        'category', p.category,
        'salePrice', round(GREATEST(p.sale_price, 0)),
        'stock', p.stock,
        'imageUrl', p.image_url,
        'images', COALESCE(to_jsonb(p.images), '[]'::jsonb),
        'description', p.description,
        'availability', CASE
          WHEN p.custom_fields->>'rivaCatalogSupplierImport' = 'true' THEN 'on_order'
          WHEN p.stock > 0 THEN 'in_stock'
          ELSE 'out_of_stock'
        END,
        'variant', public.public_product_variant(p.custom_fields),
      'createdAt', p.created_at
      ) AS item
    FROM catalog cc
    JOIN public.products p ON p.user_id = cc.user_id
    WHERE p.show_in_catalog
      AND (NOT p.catalog_only OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true')
      AND (cc.show_out_of_stock OR p.stock > 0 OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true')
      AND (
        p_after_created_at IS NULL
        OR (
          p_after_name IS NOT NULL
          AND p_after_id IS NOT NULL
          AND (p.created_at, p.name, p.id) > (p_after_created_at, p_after_name, p_after_id)
        )
      )
    ORDER BY p.created_at, p.name, p.id
    LIMIT (SELECT page_size + 1 FROM settings)
  ),
  page AS MATERIALIZED (
    SELECT eligible.*
    FROM eligible
    ORDER BY created_at, name, id
    LIMIT (SELECT page_size FROM settings)
  ),
  metadata AS (
    SELECT count(*) > (SELECT page_size FROM settings) AS has_more
    FROM eligible
  ),
  last_page_item AS (
    SELECT created_at, name, id
    FROM page
    ORDER BY created_at DESC, name DESC, id DESC
    LIMIT 1
  )
  SELECT jsonb_build_object(
    'items', COALESCE((
      SELECT jsonb_agg(page.item ORDER BY page.created_at, page.name, page.id)
      FROM page
    ), '[]'::jsonb),
    'hasMore', (SELECT metadata.has_more FROM metadata),
    'nextCursor', CASE
      WHEN (SELECT metadata.has_more FROM metadata) THEN (
        SELECT jsonb_build_object(
          'createdAt', last_page_item.created_at,
          'name', last_page_item.name,
          'id', last_page_item.id
        )
        FROM last_page_item
      )
      ELSE NULL
    END
  );
$function$;

-- Return only variants that are visible in this catalog.
CREATE OR REPLACE FUNCTION public.get_public_catalog_variants(p_slug text, p_group_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(public.get_public_catalog_product(p_slug, p.id) ORDER BY p.name, p.id), '[]'::jsonb)
  FROM public.catalog_config cc
  JOIN public.products p ON p.user_id = cc.user_id
  WHERE cc.slug = btrim(p_slug) AND cc.enabled
    AND public.business_status(cc.user_id) <> 'suspended'
    AND p.show_in_catalog
    AND (NOT p.catalog_only OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true')
    AND (cc.show_out_of_stock OR p.stock > 0 OR p.custom_fields->>'rivaCatalogSupplierImport' = 'true')
    AND lower(p.custom_fields->>'__rivastockVariantGroupId') = p_group_id::text
    AND public.public_product_variant(p.custom_fields) IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.get_public_catalog_variants(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_catalog_variants(text, uuid) TO anon, authenticated;

-- Link an existing inventory item without changing its stock or history.
CREATE OR REPLACE FUNCTION public.link_product_variant(p_anchor_id uuid, p_product_id uuid, p_value text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := public.get_owner_uid(auth.uid());
  v_anchor public.products%ROWTYPE;
  v_target public.products%ROWTYPE;
  v_variant jsonb;
  v_value text := btrim(p_value);
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.has_permission(auth.uid(), 'stock', 'write'), false) THEN
    RAISE EXCEPTION 'Sin permiso para editar stock';
  END IF;
  IF p_anchor_id = p_product_id OR v_value IS NULL OR length(v_value) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Elegí otro producto y un valor de variante válido';
  END IF;
  PERFORM 1 FROM public.products p
    WHERE p.user_id = v_uid AND p.id IN (p_anchor_id, p_product_id)
    ORDER BY p.id FOR UPDATE;
  SELECT * INTO v_anchor FROM public.products WHERE user_id = v_uid AND id = p_anchor_id;
  SELECT * INTO v_target FROM public.products WHERE user_id = v_uid AND id = p_product_id;
  IF v_anchor.id IS NULL OR v_target.id IS NULL OR coalesce(v_anchor.catalog_only, false)
    OR coalesce(v_target.catalog_only, false) THEN
    RAISE EXCEPTION 'Producto de stock no encontrado';
  END IF;
  IF auth.uid() <> v_uid AND EXISTS (
    SELECT 1 FROM public.products p
    WHERE p.user_id = v_uid AND p.id IN (p_anchor_id, p_product_id)
      AND NOT EXISTS (
        SELECT 1 FROM public.inventory_owner_memberships m
        WHERE m.user_id = v_uid AND m.actor_uid = auth.uid() AND m.can_operate
          AND (m.inventory_owner_id = p.inventory_owner_id OR EXISTS (
            SELECT 1 FROM public.inventory_holdings h WHERE h.user_id = v_uid
              AND h.product_id = p.id AND h.inventory_owner_id = m.inventory_owner_id AND h.active
          ))
      )
  ) THEN RAISE EXCEPTION 'Sin permiso para operar estos productos'; END IF;
  v_variant := public.public_product_variant(v_anchor.custom_fields);
  IF v_variant IS NULL THEN RAISE EXCEPTION 'Guardá primero la variante base'; END IF;
  IF coalesce(v_target.custom_fields, '{}'::jsonb) ? '__rivastockVariantGroupId' THEN
    RAISE EXCEPTION 'El producto ya pertenece a una familia de variantes';
  END IF;
  UPDATE public.products SET
    name = (v_variant->>'name') || ' · ' || v_value,
    custom_fields = coalesce(custom_fields, '{}'::jsonb) || jsonb_build_object(
      '__rivastockVariantGroupId', v_variant->>'groupId',
      '__rivastockVariantName', v_variant->>'name',
      '__rivastockVariantAttribute', v_variant->>'attribute',
      '__rivastockVariantValue', v_value
    ), updated_at = now()
  WHERE user_id = v_uid AND id = p_product_id
  RETURNING * INTO v_target;
  RETURN jsonb_build_object('id', v_target.id, 'name', v_target.name,
    'customFields', v_target.custom_fields, 'updatedAt', v_target.updated_at);
END;
$$;
REVOKE ALL ON FUNCTION public.link_product_variant(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_product_variant(uuid, uuid, text) TO authenticated;
NOTIFY pgrst, 'reload schema';
