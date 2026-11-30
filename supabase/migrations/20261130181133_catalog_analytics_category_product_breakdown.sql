-- Keep analytics events linked to a category while preserving the category label
-- captured at event time for category renames or deletions.
ALTER TABLE public.catalog_analytics_events
  ADD COLUMN category_id uuid REFERENCES public.categories(id) ON DELETE SET NULL;

CREATE INDEX catalog_analytics_owner_category_date_idx
  ON public.catalog_analytics_events (owner_uid, category_id, business_date DESC)
  WHERE category_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.record_public_catalog_event_v2(
  p_slug text,
  p_client_event_id uuid,
  p_session_id uuid,
  p_event_key text,
  p_channel text,
  p_product_id uuid,
  p_category_id uuid,
  p_category_key text,
  p_device text,
  p_referrer_host text,
  p_utm_source text,
  p_utm_medium text,
  p_utm_campaign text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner_uid uuid;
  v_referrer_host text;
  v_utm_source text;
  v_utm_medium text;
  v_utm_campaign text;
  v_source text;
  v_device text;
  v_session_hash text;
  v_category_id uuid;
  v_category_name text;
BEGIN
  IF p_client_event_id IS NULL OR p_session_id IS NULL THEN
    RETURN;
  END IF;
  IF COALESCE(p_channel, '') NOT IN ('retail', 'reseller') THEN
    RETURN;
  END IF;

  SELECT user_id INTO v_owner_uid
  FROM public.catalog_config
  WHERE slug = btrim(COALESCE(p_slug, '')) AND enabled
  LIMIT 1;
  IF v_owner_uid IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.catalog_analytics_event_definitions
    WHERE event_key = p_event_key AND client_trackable
  ) THEN
    RETURN;
  END IF;

  IF p_event_key IN ('product_view', 'product_open', 'add_to_cart') THEN
    IF p_product_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.id = p_product_id
        AND p.user_id = v_owner_uid
        AND (
          (p_channel = 'retail' AND p.show_in_catalog AND NOT p.catalog_only)
          OR (p_channel = 'reseller' AND EXISTS (
            SELECT 1
            FROM public.price_list_items pli
            JOIN public.price_lists pl ON pl.id = pli.price_list_id
            WHERE pli.product_id = p.id
              AND pl.user_id = v_owner_uid
              AND pl.kind = 'reseller'
              AND pl.public_enabled
          ))
        )
    ) THEN
      RETURN;
    END IF;
  END IF;

  IF p_event_key = 'category_filter' AND p_category_id IS NOT NULL THEN
    SELECT c.id, c.name INTO v_category_id, v_category_name
    FROM public.categories c
    WHERE c.id = p_category_id AND c.user_id = v_owner_uid
    LIMIT 1;
  ELSIF p_event_key = 'category_filter' AND p_channel = 'reseller' AND p_category_key = 'reseller:other' THEN
    v_category_name := 'Otros productos';
  ELSIF p_product_id IS NOT NULL THEN
    SELECT c.id, COALESCE(c.name, NULLIF(p.category, ''))
      INTO v_category_id, v_category_name
    FROM public.products p
    LEFT JOIN public.categories c
      ON c.id::text = p.category_id AND c.user_id = v_owner_uid
    WHERE p.id = p_product_id AND p.user_id = v_owner_uid
    LIMIT 1;
  END IF;

  v_category_name := NULLIF(left(btrim(regexp_replace(COALESCE(v_category_name, ''), '[[:cntrl:]]', '', 'g')), 120), '');
  v_referrer_host := NULLIF(
    left(regexp_replace(lower(btrim(COALESCE(p_referrer_host, ''))), '[^a-z0-9.-]', '', 'g'), 253),
    ''
  );
  v_utm_source := NULLIF(left(btrim(regexp_replace(COALESCE(p_utm_source, ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_medium := NULLIF(left(btrim(regexp_replace(COALESCE(p_utm_medium, ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_campaign := NULLIF(left(btrim(regexp_replace(COALESCE(p_utm_campaign, ''), '[[:cntrl:]]', '', 'g')), 120), '');
  v_source := COALESCE(v_utm_source, v_referrer_host, 'Directo');
  v_device := CASE WHEN p_device IN ('mobile', 'tablet', 'desktop') THEN p_device ELSE 'unknown' END;
  v_session_hash := md5(p_session_id::text);

  IF EXISTS (
    SELECT 1 FROM public.catalog_analytics_events e
    WHERE e.owner_uid = v_owner_uid
      AND e.session_hash = v_session_hash
      AND e.event_key = p_event_key
      AND e.product_id IS NOT DISTINCT FROM p_product_id
      AND e.category_id IS NOT DISTINCT FROM v_category_id
      AND e.channel = p_channel
      AND e.occurred_at > now() - interval '2 seconds'
  ) THEN
    RETURN;
  END IF;

  INSERT INTO public.catalog_analytics_events (
    owner_uid, client_event_id, business_date, event_key, session_hash,
    product_id, category_id, channel, source, medium, campaign,
    referrer_host, device, metadata
  ) VALUES (
    v_owner_uid, p_client_event_id, timezone('America/Argentina/Buenos_Aires', now())::date,
    p_event_key, v_session_hash, p_product_id, v_category_id, p_channel, v_source,
    v_utm_medium, v_utm_campaign, v_referrer_host, v_device,
    CASE WHEN v_category_name IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('categoryName', v_category_name) END
  )
  ON CONFLICT (owner_uid, client_event_id) WHERE client_event_id IS NOT NULL DO NOTHING;
END;
$$;

-- Preserve the original RPC so already-open or cached clients keep tracking events.
CREATE OR REPLACE FUNCTION public.record_public_catalog_event(
  p_slug text,
  p_client_event_id uuid,
  p_session_id uuid,
  p_event_key text,
  p_channel text,
  p_product_id uuid,
  p_device text,
  p_referrer_host text,
  p_utm_source text,
  p_utm_medium text,
  p_utm_campaign text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.record_public_catalog_event_v2(
    p_slug, p_client_event_id, p_session_id, p_event_key, p_channel,
    p_product_id, NULL, NULL, p_device, p_referrer_host, p_utm_source,
    p_utm_medium, p_utm_campaign
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_public_catalog_event_v2(text, uuid, uuid, text, text, uuid, uuid, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_public_catalog_event_v2(text, uuid, uuid, text, text, uuid, uuid, text, text, text, text, text, text) TO anon, authenticated;

-- Enrich the existing product events using the current owner category when one exists.
UPDATE public.catalog_analytics_events e
SET category_id = c.id,
    metadata = e.metadata || jsonb_build_object('categoryName', c.name)
FROM public.products p
JOIN public.categories c ON c.id::text = p.category_id AND c.user_id = p.user_id
WHERE e.product_id = p.id
  AND e.owner_uid = p.user_id
  AND e.category_id IS NULL
  AND e.event_key IN ('product_view', 'product_open', 'add_to_cart', 'whatsapp_click', 'share_click');

CREATE OR REPLACE FUNCTION public.get_catalog_analytics_breakdown(
  p_from date,
  p_to date,
  p_channel text DEFAULT 'all'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_owner_uid uuid;
  v_categories jsonb;
  v_products jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;
  v_owner_uid := public.get_owner_uid(v_caller);
  IF NOT public.has_permission(v_caller, 'ventas', 'read') THEN
    RAISE EXCEPTION 'Sin permiso para leer analítica del catálogo';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR (p_to - p_from) > 365 THEN
    RAISE EXCEPTION 'Rango de fechas inválido (máximo 366 días)';
  END IF;
  IF COALESCE(p_channel, '') NOT IN ('all', 'retail', 'reseller') THEN
    RAISE EXCEPTION 'Canal inválido';
  END IF;

  WITH categorized_events AS (
    SELECT e.event_key, e.product_id, e.session_hash,
      COALESCE(e.category_id, c.id) AS category_id,
      COALESCE(c.name, NULLIF(e.metadata->>'categoryName', ''), NULLIF(p.category, ''), 'Sin categoría') AS category_name
    FROM public.catalog_analytics_events e
    LEFT JOIN public.products p ON p.id = e.product_id AND p.user_id = v_owner_uid
    LEFT JOIN public.categories c
      ON c.user_id = v_owner_uid
      AND c.id::text = COALESCE(e.category_id::text, p.category_id)
    WHERE e.owner_uid = v_owner_uid
      AND e.business_date BETWEEN p_from AND p_to
      AND (p_channel = 'all' OR e.channel = p_channel)
      AND (
        e.event_key IN ('product_view', 'product_open', 'add_to_cart')
        OR (e.event_key IN ('whatsapp_click', 'share_click') AND e.product_id IS NOT NULL)
        OR (e.event_key = 'category_filter' AND (e.category_id IS NOT NULL OR e.metadata ? 'categoryName'))
      )
  ), category_events AS (
    SELECT category_id, category_name,
      count(*) FILTER (WHERE event_key = 'product_view') AS product_views,
      count(*) FILTER (WHERE event_key = 'product_open') AS product_opens,
      count(*) FILTER (WHERE event_key = 'category_filter') AS filter_selections,
      count(*) FILTER (WHERE event_key = 'add_to_cart') AS cart_adds,
      count(*) FILTER (WHERE event_key = 'whatsapp_click') AS whatsapp_clicks,
      count(*) FILTER (WHERE event_key = 'share_click') AS shares,
      count(DISTINCT session_hash) FILTER (WHERE event_key IN ('product_view', 'product_open') AND session_hash IS NOT NULL) AS visitors,
      count(DISTINCT product_id) FILTER (WHERE event_key IN ('product_view', 'product_open') AND product_id IS NOT NULL) AS products
    FROM categorized_events
    GROUP BY category_id, category_name
  ), category_order_lines AS (
    SELECT e.order_id, e.session_hash,
      c.id AS category_id,
      COALESCE(c.name, NULLIF(p.category, ''), 'Sin categoría') AS category_name,
      COALESCE((item.value->>'quantity')::integer, 0) AS quantity,
      COALESCE((item.value->>'price')::numeric, 0) AS price
    FROM public.catalog_analytics_events e
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(e.metadata->'items') = 'array' THEN e.metadata->'items' ELSE '[]'::jsonb END
    ) AS item(value)
    LEFT JOIN public.products p ON p.id = (item.value->>'productId')::uuid AND p.user_id = v_owner_uid
    LEFT JOIN public.categories c ON c.user_id = v_owner_uid AND c.id::text = p.category_id
    WHERE e.owner_uid = v_owner_uid
      AND e.business_date BETWEEN p_from AND p_to
      AND e.event_key = 'order_submitted'
      AND (p_channel = 'all' OR e.channel = p_channel)
      AND COALESCE(item.value->>'productId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ), category_orders AS (
    SELECT category_id, category_name,
      count(DISTINCT order_id) AS orders,
      count(DISTINCT session_hash) AS order_sessions,
      sum(quantity) AS units,
      sum(quantity * price) AS order_value
    FROM category_order_lines
    GROUP BY category_id, category_name
  ), category_keys AS (
    SELECT category_id, category_name,
      COALESCE(category_id::text, 'name:' || lower(category_name)) AS category_key
    FROM category_events
    UNION
    SELECT category_id, category_name,
      COALESCE(category_id::text, 'name:' || lower(category_name)) AS category_key
    FROM category_orders
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'categoryId', k.category_id,
    'name', k.category_name,
    'productViews', COALESCE(ce.product_views, 0),
    'productOpens', COALESCE(ce.product_opens, 0),
    'filterSelections', COALESCE(ce.filter_selections, 0),
    'cartAdds', COALESCE(ce.cart_adds, 0),
    'whatsappClicks', COALESCE(ce.whatsapp_clicks, 0),
    'shares', COALESCE(ce.shares, 0),
    'visitors', COALESCE(ce.visitors, 0),
    'orders', COALESCE(co.orders, 0),
    'orderSessions', COALESCE(co.order_sessions, 0),
    'units', COALESCE(co.units, 0),
    'orderValue', COALESCE(co.order_value, 0),
    'products', COALESCE(ce.products, 0)
  ) ORDER BY COALESCE(ce.product_views, 0) + COALESCE(ce.product_opens, 0) DESC,
    COALESCE(ce.filter_selections, 0) DESC, COALESCE(co.orders, 0) DESC, k.category_name), '[]'::jsonb)
  INTO v_categories
  FROM category_keys k
  LEFT JOIN category_events ce ON ce.category_id IS NOT DISTINCT FROM k.category_id AND ce.category_name = k.category_name
  LEFT JOIN category_orders co ON co.category_id IS NOT DISTINCT FROM k.category_id AND co.category_name = k.category_name;

  WITH product_events AS (
    SELECT e.product_id,
      count(*) FILTER (WHERE e.event_key = 'product_view') AS views,
      count(*) FILTER (WHERE e.event_key = 'product_open') AS opens,
      count(*) FILTER (WHERE e.event_key = 'add_to_cart') AS cart_adds,
      count(*) FILTER (WHERE e.event_key = 'whatsapp_click') AS whatsapp_clicks,
      count(*) FILTER (WHERE e.event_key = 'share_click') AS shares,
      count(DISTINCT e.session_hash) FILTER (WHERE e.event_key IN ('product_view', 'product_open') AND e.session_hash IS NOT NULL) AS visitors,
      COALESCE(c.name, NULLIF(e.metadata->>'categoryName', ''), NULLIF(p.category, ''), 'Sin categoría') AS category_name
    FROM public.catalog_analytics_events e
    JOIN public.products p ON p.id = e.product_id AND p.user_id = v_owner_uid
    LEFT JOIN public.categories c ON c.user_id = v_owner_uid AND c.id::text = COALESCE(e.category_id::text, p.category_id)
    WHERE e.owner_uid = v_owner_uid
      AND e.business_date BETWEEN p_from AND p_to
      AND e.event_key IN ('product_view', 'product_open', 'add_to_cart', 'whatsapp_click', 'share_click')
      AND (p_channel = 'all' OR e.channel = p_channel)
    GROUP BY e.product_id, c.name, e.metadata->>'categoryName', p.category
  ), product_order_items AS (
    SELECT (item.value->>'productId')::uuid AS product_id,
      count(DISTINCT e.order_id) AS orders,
      sum(COALESCE((item.value->>'quantity')::integer, 0)) AS units,
      sum(COALESCE((item.value->>'quantity')::numeric, 0) * COALESCE((item.value->>'price')::numeric, 0)) AS order_value
    FROM public.catalog_analytics_events e
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(e.metadata->'items') = 'array' THEN e.metadata->'items' ELSE '[]'::jsonb END
    ) AS item(value)
    WHERE e.owner_uid = v_owner_uid
      AND e.business_date BETWEEN p_from AND p_to
      AND e.event_key = 'order_submitted'
      AND (p_channel = 'all' OR e.channel = p_channel)
      AND COALESCE(item.value->>'productId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    GROUP BY (item.value->>'productId')::uuid
  ), product_ids AS (
    SELECT product_id FROM product_events
    UNION
    SELECT product_id FROM product_order_items
  ), product_rows AS (
    SELECT i.product_id,
      COALESCE(p.name, 'Producto eliminado') AS name,
      COALESCE(pe.category_name, c.name, NULLIF(p.category, ''), 'Sin categoría') AS category,
      COALESCE(pe.views, 0) AS views,
      COALESCE(pe.opens, 0) AS opens,
      COALESCE(pe.cart_adds, 0) AS cart_adds,
      COALESCE(pe.whatsapp_clicks, 0) AS whatsapp_clicks,
      COALESCE(pe.shares, 0) AS shares,
      COALESCE(pe.visitors, 0) AS visitors,
      COALESCE(oi.orders, 0) AS orders,
      COALESCE(oi.units, 0) AS units,
      COALESCE(oi.order_value, 0) AS order_value
    FROM product_ids i
    LEFT JOIN product_events pe ON pe.product_id = i.product_id
    LEFT JOIN product_order_items oi ON oi.product_id = i.product_id
    LEFT JOIN public.products p ON p.id = i.product_id AND p.user_id = v_owner_uid
    LEFT JOIN public.categories c ON c.user_id = v_owner_uid AND c.id::text = p.category_id
    ORDER BY COALESCE(pe.views, 0) + COALESCE(pe.opens, 0) DESC,
      COALESCE(pe.whatsapp_clicks, 0) + COALESCE(pe.shares, 0) DESC,
      COALESCE(pe.cart_adds, 0) DESC, COALESCE(oi.orders, 0) DESC, name
    LIMIT 20
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'productId', product_id,
    'name', name,
    'category', category,
    'views', views,
    'opens', opens,
    'cartAdds', cart_adds,
    'whatsappClicks', whatsapp_clicks,
    'shares', shares,
    'visitors', visitors,
    'orders', orders,
    'units', units,
    'orderValue', order_value
  ) ORDER BY views + opens DESC, whatsapp_clicks + shares DESC, cart_adds DESC, orders DESC, name), '[]'::jsonb)
  INTO v_products
  FROM product_rows;

  RETURN jsonb_build_object('categories', v_categories, 'products', v_products);
END;
$$;

REVOKE ALL ON FUNCTION public.get_catalog_analytics_breakdown(date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_catalog_analytics_breakdown(date, date, text) TO authenticated;
