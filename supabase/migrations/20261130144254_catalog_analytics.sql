BEGIN;

CREATE TABLE catalog_analytics_event_definitions (
  event_key text PRIMARY KEY CHECK (event_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  label text NOT NULL,
  group_key text NOT NULL,
  client_trackable boolean NOT NULL DEFAULT true,
  funnel_order smallint,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO catalog_analytics_event_definitions (event_key, label, group_key, client_trackable, funnel_order)
VALUES
  ('catalog_view', 'Visita al catálogo', 'tráfico', true, 1),
  ('product_view', 'Vista de producto', 'interacción', true, 2),
  ('product_open', 'Producto abierto', 'interacción', true, NULL),
  ('search', 'Búsqueda', 'interacción', true, NULL),
  ('category_filter', 'Filtro de categoría', 'interacción', true, NULL),
  ('add_to_cart', 'Producto agregado al carrito', 'conversión', true, 3),
  ('whatsapp_click', 'Clic en WhatsApp', 'contacto', true, NULL),
  ('share_click', 'Catálogo o producto compartido', 'difusión', true, NULL),
  ('bot_question', 'Consulta al asistente', 'asistente', true, NULL),
  ('checkout_start', 'Inicio del pedido', 'conversión', true, 4),
  ('order_submitted', 'Pedido enviado', 'conversión', false, 5)
ON CONFLICT (event_key) DO NOTHING;

CREATE TABLE catalog_analytics_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  client_event_id uuid,
  order_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  business_date date NOT NULL DEFAULT (timezone('America/Argentina/Buenos_Aires', now())::date),
  event_key text NOT NULL REFERENCES catalog_analytics_event_definitions(event_key),
  session_hash text,
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  channel text NOT NULL DEFAULT 'retail' CHECK (channel IN ('retail', 'reseller')),
  source text NOT NULL DEFAULT 'Directo',
  medium text,
  campaign text,
  referrer_host text,
  device text NOT NULL DEFAULT 'unknown' CHECK (device IN ('mobile', 'tablet', 'desktop', 'unknown')),
  value numeric(14, 2),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CHECK (client_event_id IS NOT NULL OR order_id IS NOT NULL)
);

CREATE UNIQUE INDEX catalog_analytics_client_event_uidx
  ON catalog_analytics_events (owner_uid, client_event_id)
  WHERE client_event_id IS NOT NULL;
CREATE UNIQUE INDEX catalog_analytics_order_uidx
  ON catalog_analytics_events (order_id)
  WHERE order_id IS NOT NULL;
CREATE INDEX catalog_analytics_owner_date_idx
  ON catalog_analytics_events (owner_uid, business_date DESC, event_key);
CREATE INDEX catalog_analytics_owner_product_date_idx
  ON catalog_analytics_events (owner_uid, product_id, business_date DESC)
  WHERE product_id IS NOT NULL;
CREATE INDEX catalog_analytics_owner_session_date_idx
  ON catalog_analytics_events (owner_uid, session_hash, business_date DESC)
  WHERE session_hash IS NOT NULL;

ALTER TABLE catalog_analytics_event_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_analytics_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE catalog_analytics_event_definitions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE catalog_analytics_events FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION record_public_catalog_event(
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
SET search_path = public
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
BEGIN
  IF p_client_event_id IS NULL OR p_session_id IS NULL THEN
    RETURN;
  END IF;
  IF COALESCE(p_channel, '') NOT IN ('retail', 'reseller') THEN
    RETURN;
  END IF;

  SELECT user_id INTO v_owner_uid
  FROM catalog_config
  WHERE slug = btrim(COALESCE(p_slug, '')) AND enabled
  LIMIT 1;
  IF v_owner_uid IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM catalog_analytics_event_definitions
    WHERE event_key = p_event_key AND client_trackable
  ) THEN
    RETURN;
  END IF;

  IF p_event_key IN ('product_view', 'product_open', 'add_to_cart') THEN
    IF p_product_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM products p
      WHERE p.id = p_product_id
        AND p.user_id = v_owner_uid
        AND (
          (p_channel = 'retail' AND p.show_in_catalog AND NOT p.catalog_only)
          OR (p_channel = 'reseller' AND EXISTS (
            SELECT 1
            FROM price_list_items pli
            JOIN price_lists pl ON pl.id = pli.price_list_id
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
    SELECT 1 FROM catalog_analytics_events e
    WHERE e.owner_uid = v_owner_uid
      AND e.session_hash = v_session_hash
      AND e.event_key = p_event_key
      AND e.product_id IS NOT DISTINCT FROM p_product_id
      AND e.channel = p_channel
      AND e.occurred_at > now() - interval '2 seconds'
  ) THEN
    RETURN;
  END IF;

  INSERT INTO catalog_analytics_events (
    owner_uid, client_event_id, business_date, event_key, session_hash,
    product_id, channel, source, medium, campaign, referrer_host, device
  ) VALUES (
    v_owner_uid, p_client_event_id, timezone('America/Argentina/Buenos_Aires', now())::date,
    p_event_key, v_session_hash, p_product_id, p_channel, v_source,
    v_utm_medium, v_utm_campaign, v_referrer_host, v_device
  )
  ON CONFLICT (owner_uid, client_event_id) WHERE client_event_id IS NOT NULL DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION record_public_catalog_event(text, uuid, uuid, text, text, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_public_catalog_event(text, uuid, uuid, text, text, uuid, text, text, text, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION record_catalog_order_analytics(
  p_order_id uuid,
  p_session_id uuid,
  p_device text,
  p_referrer_host text,
  p_utm_source text,
  p_utm_medium text,
  p_utm_campaign text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner_uid uuid;
  v_total numeric;
  v_channel text;
  v_items jsonb;
  v_referrer_host text;
  v_utm_source text;
  v_utm_medium text;
  v_utm_campaign text;
  v_source text;
  v_device text;
BEGIN
  IF p_order_id IS NULL OR p_session_id IS NULL THEN
    RETURN;
  END IF;

  SELECT o.user_id, o.total, o.channel, o.items
    INTO v_owner_uid, v_total, v_channel, v_items
  FROM orders o
  WHERE o.id = p_order_id;
  IF v_owner_uid IS NULL THEN
    RETURN;
  END IF;

  v_referrer_host := NULLIF(
    left(regexp_replace(lower(btrim(COALESCE(p_referrer_host, ''))), '[^a-z0-9.-]', '', 'g'), 253),
    ''
  );
  v_utm_source := NULLIF(left(btrim(regexp_replace(COALESCE(p_utm_source, ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_medium := NULLIF(left(btrim(regexp_replace(COALESCE(p_utm_medium, ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_campaign := NULLIF(left(btrim(regexp_replace(COALESCE(p_utm_campaign, ''), '[[:cntrl:]]', '', 'g')), 120), '');
  v_source := COALESCE(v_utm_source, v_referrer_host, 'Directo');
  v_device := CASE WHEN p_device IN ('mobile', 'tablet', 'desktop') THEN p_device ELSE 'unknown' END;

  INSERT INTO catalog_analytics_events (
    owner_uid, order_id, business_date, event_key, session_hash, channel,
    source, medium, campaign, referrer_host, device, value, metadata
  ) VALUES (
    v_owner_uid, p_order_id, timezone('America/Argentina/Buenos_Aires', now())::date,
    'order_submitted', md5(p_session_id::text), v_channel, v_source,
    v_utm_medium, v_utm_campaign, v_referrer_host, v_device, v_total,
    jsonb_build_object('items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'productId', item.value->>'productId',
        'quantity', COALESCE((item.value->>'quantity')::integer, 0),
        'price', COALESCE((item.value->>'price')::numeric, 0)
      ))
      FROM jsonb_array_elements(COALESCE(v_items, '[]'::jsonb)) AS item(value)
    ), '[]'::jsonb))
  )
  ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION record_catalog_order_analytics(uuid, uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION create_public_catalog_order_with_analytics(
  p_slug text,
  p_channel text,
  p_access_code text,
  p_customer jsonb,
  p_items jsonb,
  p_session_id uuid,
  p_device text,
  p_referrer_host text,
  p_utm_source text,
  p_utm_medium text,
  p_utm_campaign text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
  v_order_id uuid;
BEGIN
  v_result := create_public_catalog_order(p_slug, p_channel, p_access_code, p_customer, p_items);
  v_order_id := (v_result->>'id')::uuid;
  BEGIN
    PERFORM record_catalog_order_analytics(v_order_id, p_session_id, p_device, p_referrer_host, p_utm_source, p_utm_medium, p_utm_campaign);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION create_public_catalog_order_with_analytics(text, text, text, jsonb, jsonb, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_public_catalog_order_with_analytics(text, text, text, jsonb, jsonb, uuid, text, text, text, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION create_public_reseller_supplier_round_order_with_analytics(
  p_slug text,
  p_access_code text,
  p_round_id uuid,
  p_customer jsonb,
  p_items jsonb,
  p_session_id uuid,
  p_device text,
  p_referrer_host text,
  p_utm_source text,
  p_utm_medium text,
  p_utm_campaign text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  v_result := create_public_reseller_supplier_round_order(p_slug, p_access_code, p_round_id, p_customer, p_items);
  BEGIN
    PERFORM record_catalog_order_analytics((v_result->>'id')::uuid, p_session_id, p_device, p_referrer_host, p_utm_source, p_utm_medium, p_utm_campaign);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION create_public_reseller_supplier_round_order_with_analytics(text, text, uuid, jsonb, jsonb, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_public_reseller_supplier_round_order_with_analytics(text, text, uuid, jsonb, jsonb, uuid, text, text, text, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION create_public_super_offer_order_with_analytics(
  p_slug text,
  p_batch_id uuid,
  p_customer jsonb,
  p_items jsonb,
  p_session_id uuid,
  p_device text,
  p_referrer_host text,
  p_utm_source text,
  p_utm_medium text,
  p_utm_campaign text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  v_result := create_public_super_offer_order(p_slug, p_batch_id, p_customer, p_items);
  BEGIN
    PERFORM record_catalog_order_analytics((v_result->>'id')::uuid, p_session_id, p_device, p_referrer_host, p_utm_source, p_utm_medium, p_utm_campaign);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION create_public_super_offer_order_with_analytics(text, uuid, jsonb, jsonb, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_public_super_offer_order_with_analytics(text, uuid, jsonb, jsonb, uuid, text, text, text, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION get_catalog_analytics(
  p_from date,
  p_to date,
  p_channel text DEFAULT 'all'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_owner_uid uuid;
  v_previous_from date;
  v_previous_to date;
  v_catalog_slug text;
  v_summary jsonb;
  v_previous_summary jsonb;
  v_daily jsonb;
  v_funnel jsonb;
  v_event_totals jsonb;
  v_sources jsonb;
  v_devices jsonb;
  v_products jsonb;
  v_hours jsonb;
  v_weekdays jsonb;
  v_tracked_since date;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;
  v_owner_uid := get_owner_uid(v_caller);
  IF NOT has_permission(v_caller, 'ventas', 'read') THEN
    RAISE EXCEPTION 'Sin permiso para leer analítica del catálogo';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR (p_to - p_from) > 365 THEN
    RAISE EXCEPTION 'Rango de fechas inválido (máximo 366 días)';
  END IF;
  IF COALESCE(p_channel, '') NOT IN ('all', 'retail', 'reseller') THEN
    RAISE EXCEPTION 'Canal inválido';
  END IF;

  v_previous_from := p_from - (p_to - p_from + 1);
  v_previous_to := p_from - 1;
  SELECT slug INTO v_catalog_slug
  FROM catalog_config
  WHERE user_id = v_owner_uid
  ORDER BY updated_at DESC
  LIMIT 1;
  SELECT min(business_date) INTO v_tracked_since
  FROM catalog_analytics_events
  WHERE owner_uid = v_owner_uid;

  SELECT jsonb_build_object(
    'visits', count(*) FILTER (WHERE event_key = 'catalog_view'),
    'visitors', count(DISTINCT session_hash) FILTER (WHERE event_key = 'catalog_view' AND session_hash IS NOT NULL),
    'productViews', count(*) FILTER (WHERE event_key = 'product_view'),
    'productOpens', count(*) FILTER (WHERE event_key = 'product_open'),
    'searches', count(*) FILTER (WHERE event_key = 'search'),
    'categoryFilters', count(*) FILTER (WHERE event_key = 'category_filter'),
    'addToCart', count(*) FILTER (WHERE event_key = 'add_to_cart'),
    'whatsappClicks', count(*) FILTER (WHERE event_key = 'whatsapp_click'),
    'shares', count(*) FILTER (WHERE event_key = 'share_click'),
    'botQuestions', count(*) FILTER (WHERE event_key = 'bot_question'),
    'checkoutStarts', count(*) FILTER (WHERE event_key = 'checkout_start'),
    'orders', count(*) FILTER (WHERE event_key = 'order_submitted'),
    'convertedVisitors', count(DISTINCT session_hash) FILTER (WHERE event_key = 'order_submitted' AND session_hash IS NOT NULL),
    'orderValue', COALESCE(sum(value) FILTER (WHERE event_key = 'order_submitted'), 0)
  ) INTO v_summary
  FROM catalog_analytics_events
  WHERE owner_uid = v_owner_uid
    AND business_date BETWEEN p_from AND p_to
    AND (p_channel = 'all' OR channel = p_channel);

  SELECT jsonb_build_object(
    'visits', count(*) FILTER (WHERE event_key = 'catalog_view'),
    'visitors', count(DISTINCT session_hash) FILTER (WHERE event_key = 'catalog_view' AND session_hash IS NOT NULL),
    'productViews', count(*) FILTER (WHERE event_key = 'product_view'),
    'productOpens', count(*) FILTER (WHERE event_key = 'product_open'),
    'searches', count(*) FILTER (WHERE event_key = 'search'),
    'categoryFilters', count(*) FILTER (WHERE event_key = 'category_filter'),
    'addToCart', count(*) FILTER (WHERE event_key = 'add_to_cart'),
    'whatsappClicks', count(*) FILTER (WHERE event_key = 'whatsapp_click'),
    'shares', count(*) FILTER (WHERE event_key = 'share_click'),
    'botQuestions', count(*) FILTER (WHERE event_key = 'bot_question'),
    'checkoutStarts', count(*) FILTER (WHERE event_key = 'checkout_start'),
    'orders', count(*) FILTER (WHERE event_key = 'order_submitted'),
    'convertedVisitors', count(DISTINCT session_hash) FILTER (WHERE event_key = 'order_submitted' AND session_hash IS NOT NULL),
    'orderValue', COALESCE(sum(value) FILTER (WHERE event_key = 'order_submitted'), 0)
  ) INTO v_previous_summary
  FROM catalog_analytics_events
  WHERE owner_uid = v_owner_uid
    AND business_date BETWEEN v_previous_from AND v_previous_to
    AND (p_channel = 'all' OR channel = p_channel);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'date', d.day::date,
    'visits', COALESCE(a.visits, 0),
    'visitors', COALESCE(a.visitors, 0),
    'productViews', COALESCE(a.product_views, 0),
    'addToCart', COALESCE(a.add_to_cart, 0),
    'whatsappClicks', COALESCE(a.whatsapp_clicks, 0),
    'orders', COALESCE(a.orders, 0)
  ) ORDER BY d.day), '[]'::jsonb) INTO v_daily
  FROM generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') AS d(day)
  LEFT JOIN LATERAL (
    SELECT
      count(*) FILTER (WHERE event_key = 'catalog_view') AS visits,
      count(DISTINCT session_hash) FILTER (WHERE event_key = 'catalog_view' AND session_hash IS NOT NULL) AS visitors,
      count(*) FILTER (WHERE event_key = 'product_view') AS product_views,
      count(*) FILTER (WHERE event_key = 'add_to_cart') AS add_to_cart,
      count(*) FILTER (WHERE event_key = 'whatsapp_click') AS whatsapp_clicks,
      count(*) FILTER (WHERE event_key = 'order_submitted') AS orders
    FROM catalog_analytics_events e
    WHERE e.owner_uid = v_owner_uid
      AND e.business_date = d.day::date
      AND (p_channel = 'all' OR e.channel = p_channel)
  ) a ON true;

  SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.funnel_order), '[]'::jsonb) INTO v_funnel
  FROM (
    SELECT d.event_key, d.label, d.funnel_order,
      count(e.id) AS events, count(DISTINCT e.session_hash) AS sessions
    FROM catalog_analytics_event_definitions d
    LEFT JOIN catalog_analytics_events e
      ON e.owner_uid = v_owner_uid AND e.event_key = d.event_key
      AND e.business_date BETWEEN p_from AND p_to
      AND (p_channel = 'all' OR e.channel = p_channel)
    WHERE d.funnel_order IS NOT NULL
    GROUP BY d.event_key, d.label, d.funnel_order
  ) f;

  SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.group_key, t.event_key), '[]'::jsonb) INTO v_event_totals
  FROM (
    SELECT d.event_key, d.label, d.group_key,
      count(e.id) AS events, count(DISTINCT e.session_hash) AS sessions
    FROM catalog_analytics_event_definitions d
    LEFT JOIN catalog_analytics_events e
      ON e.owner_uid = v_owner_uid AND e.event_key = d.event_key
      AND e.business_date BETWEEN p_from AND p_to
      AND (p_channel = 'all' OR e.channel = p_channel)
    GROUP BY d.event_key, d.label, d.group_key
  ) t;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'source', s.source, 'visits', s.visits, 'orders', s.orders, 'visitors', s.visitors
  ) ORDER BY s.visits DESC, s.source), '[]'::jsonb) INTO v_sources
  FROM (
    SELECT source,
      count(*) FILTER (WHERE event_key = 'catalog_view') AS visits,
      count(*) FILTER (WHERE event_key = 'order_submitted') AS orders,
      count(DISTINCT session_hash) FILTER (WHERE event_key = 'catalog_view' AND session_hash IS NOT NULL) AS visitors
    FROM catalog_analytics_events
    WHERE owner_uid = v_owner_uid AND business_date BETWEEN p_from AND p_to
      AND event_key IN ('catalog_view', 'order_submitted')
      AND (p_channel = 'all' OR channel = p_channel)
    GROUP BY source
    ORDER BY visits DESC, source
    LIMIT 8
  ) s;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('device', d.device, 'visits', d.visits)
    ORDER BY d.visits DESC, d.device), '[]'::jsonb) INTO v_devices
  FROM (
    SELECT device, count(*) AS visits
    FROM catalog_analytics_events
    WHERE owner_uid = v_owner_uid AND business_date BETWEEN p_from AND p_to
      AND event_key = 'catalog_view'
      AND (p_channel = 'all' OR channel = p_channel)
    GROUP BY device
  ) d;

  WITH product_events AS (
    SELECT product_id,
      count(*) FILTER (WHERE event_key = 'product_view') AS views,
      count(*) FILTER (WHERE event_key = 'product_open') AS opens,
      count(*) FILTER (WHERE event_key = 'add_to_cart') AS cart_adds
    FROM catalog_analytics_events
    WHERE owner_uid = v_owner_uid AND business_date BETWEEN p_from AND p_to
      AND product_id IS NOT NULL
      AND (p_channel = 'all' OR channel = p_channel)
    GROUP BY product_id
  ), order_items AS (
    SELECT (item.value->>'productId')::uuid AS product_id,
      count(DISTINCT e.order_id) AS orders,
      sum(COALESCE((item.value->>'quantity')::integer, 0)) AS units,
      sum(COALESCE((item.value->>'quantity')::numeric, 0) * COALESCE((item.value->>'price')::numeric, 0)) AS value
    FROM catalog_analytics_events e
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(e.metadata->'items') = 'array' THEN e.metadata->'items' ELSE '[]'::jsonb END
    ) AS item(value)
    WHERE e.owner_uid = v_owner_uid AND e.business_date BETWEEN p_from AND p_to
      AND e.event_key = 'order_submitted'
      AND (p_channel = 'all' OR e.channel = p_channel)
      AND COALESCE(item.value->>'productId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    GROUP BY (item.value->>'productId')::uuid
  ), product_ids AS (
    SELECT product_id FROM product_events UNION SELECT product_id FROM order_items
  ), product_rows AS (
    SELECT
      i.product_id,
      COALESCE(p.name, 'Producto eliminado') AS name,
      COALESCE(pe.views, 0) AS views,
      COALESCE(pe.opens, 0) AS opens,
      COALESCE(pe.cart_adds, 0) AS cart_adds,
      COALESCE(oi.orders, 0) AS orders,
      COALESCE(oi.units, 0) AS units,
      COALESCE(oi.value, 0) AS order_value
    FROM product_ids i
    LEFT JOIN product_events pe ON pe.product_id = i.product_id
    LEFT JOIN order_items oi ON oi.product_id = i.product_id
    LEFT JOIN products p ON p.id = i.product_id AND p.user_id = v_owner_uid
    ORDER BY COALESCE(pe.views, 0) DESC, COALESCE(pe.cart_adds, 0) DESC, COALESCE(oi.orders, 0) DESC
    LIMIT 10
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'productId', product_id,
    'name', name,
    'views', views,
    'opens', opens,
    'cartAdds', cart_adds,
    'orders', orders,
    'units', units,
    'orderValue', order_value
  ) ORDER BY views DESC, cart_adds DESC, orders DESC), '[]'::jsonb)
  INTO v_products
  FROM product_rows;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('hour', h.hour, 'visits', COALESCE(v.visits, 0)) ORDER BY h.hour), '[]'::jsonb)
  INTO v_hours
  FROM generate_series(0, 23) AS h(hour)
  LEFT JOIN (
    SELECT extract(hour FROM occurred_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::integer AS hour,
      count(*) AS visits
    FROM catalog_analytics_events
    WHERE owner_uid = v_owner_uid AND business_date BETWEEN p_from AND p_to
      AND event_key = 'catalog_view'
      AND (p_channel = 'all' OR channel = p_channel)
    GROUP BY 1
  ) v ON v.hour = h.hour;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('weekday', d.weekday, 'visits', COALESCE(v.visits, 0)) ORDER BY d.weekday), '[]'::jsonb)
  INTO v_weekdays
  FROM generate_series(0, 6) AS d(weekday)
  LEFT JOIN (
    SELECT extract(dow FROM business_date)::integer AS weekday, count(*) AS visits
    FROM catalog_analytics_events
    WHERE owner_uid = v_owner_uid AND business_date BETWEEN p_from AND p_to
      AND event_key = 'catalog_view'
      AND (p_channel = 'all' OR channel = p_channel)
    GROUP BY 1
  ) v ON v.weekday = d.weekday;

  RETURN jsonb_build_object(
    'slug', v_catalog_slug,
    'trackedSince', v_tracked_since,
    'summary', v_summary,
    'previousSummary', v_previous_summary,
    'daily', v_daily,
    'funnel', v_funnel,
    'eventTotals', v_event_totals,
    'sources', v_sources,
    'devices', v_devices,
    'products', v_products,
    'hours', v_hours,
    'weekdays', v_weekdays
  );
END;
$$;

REVOKE ALL ON FUNCTION get_catalog_analytics(date, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION get_catalog_analytics(date, date, text) FROM anon;
GRANT EXECUTE ON FUNCTION get_catalog_analytics(date, date, text) TO authenticated;

COMMIT;
