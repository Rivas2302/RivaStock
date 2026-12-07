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
        'imageUrl', CASE
          WHEN p.image_url LIKE 'data:image/%;base64,%'
            AND COALESCE(p.images[1], '') LIKE 'https://%'
          THEN NULL
          ELSE p.image_url
        END,
        'images', COALESCE(to_jsonb(p.images), '[]'::jsonb),
        'description', p.description,
        'availability', CASE
          WHEN p.custom_fields->>'rivaCatalogSupplierImport' = 'true' THEN 'on_order'
          WHEN p.stock > 0 THEN 'in_stock'
          ELSE 'out_of_stock'
        END,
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

REVOKE ALL ON FUNCTION public.get_public_catalog_products_page(text, integer, timestamptz, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_catalog_products_page(text, integer, timestamptz, text, uuid)
  TO anon, authenticated;
