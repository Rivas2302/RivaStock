-- Reconcile report ticket totals with item lines and separate sale/payment dates.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_sales_report(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_uid uuid;
  v_result jsonb;
BEGIN
  IF v_caller IS NULL THEN RAISE EXCEPTION 'No autenticado'; END IF;
  v_uid := get_owner_uid(v_caller);
  IF NOT has_permission(v_caller, 'ventas', 'read') THEN
    RAISE EXCEPTION 'Sin permiso para leer ventas';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RAISE EXCEPTION 'Rango de fechas inválido';
  END IF;
  IF (p_to - p_from) > 366 THEN
    RAISE EXCEPTION 'El rango no puede superar 366 días';
  END IF;

  WITH scoped_sales AS (
    SELECT s.*,
      COALESCE(s.shipping_amount, 0)::numeric AS report_shipping
    FROM public.sales s
    WHERE s.user_id = v_uid
      AND s.date BETWEEN p_from AND p_to
  ),
  cash_receipts AS (
    SELECT cf.id::text AS event_id,
      cf.sale_id,
      cf.date AS payment_date,
      GREATEST(COALESCE(cf.amount, 0), 0)::numeric AS amount,
      COALESCE(cf.payment_method, 'Sin especificar')::text AS payment_method,
      COALESCE(cf.description, '')::text AS description,
      cf.created_at,
      false AS legacy_fallback
    FROM public.cash_flow cf
    WHERE cf.user_id = v_uid
      AND cf.type = 'Ingreso'
      AND cf.source = 'Venta'
      AND cf.status = 'Pagado'
      AND cf.amount > 0
  ),
  legacy_fallback_receipts AS (
    -- Older paid tickets without a cash-flow row have no payment timestamp;
    -- use their sale date and make that limitation visible in the detail.
    SELECT ('legacy:' || s.id::text) AS event_id,
      s.id AS sale_id,
      s.date AS payment_date,
      GREATEST(COALESCE(s.total, 0), 0)::numeric AS amount,
      COALESCE(s.payment_method, 'Sin especificar')::text AS payment_method,
      'Cobro estimado por venta pagada sin movimiento de caja'::text AS description,
      s.created_at,
      true AS legacy_fallback
    FROM public.sales s
    WHERE s.user_id = v_uid
      AND s.status = 'Pagado'
      AND NOT EXISTS (
        SELECT 1 FROM public.cash_flow cf
        WHERE cf.user_id = s.user_id
          AND cf.sale_id = s.id
          AND cf.type = 'Ingreso'
          AND cf.source = 'Venta'
          AND cf.status = 'Pagado'
          AND cf.amount > 0
      )
  ),
  receipt_events AS (
    SELECT * FROM cash_receipts
    UNION ALL
    SELECT * FROM legacy_fallback_receipts
  ),
  receipt_totals AS (
    SELECT sale_id, SUM(amount) AS amount
    FROM receipt_events
    WHERE sale_id IS NOT NULL
    GROUP BY sale_id
  ),
  sale_money AS (
    SELECT s.*,
      CASE
        WHEN COALESCE(rt.amount, 0) > 0
          THEN LEAST(GREATEST(s.total, 0), rt.amount)
        WHEN s.status = 'Pagado'
          THEN GREATEST(s.total, 0)
        ELSE 0
      END::numeric AS collected_to_date,
      GREATEST(
        COALESCE(s.total, 0) -
        CASE
          WHEN COALESCE(rt.amount, 0) > 0
            THEN LEAST(GREATEST(s.total, 0), rt.amount)
          WHEN s.status = 'Pagado'
            THEN GREATEST(s.total, 0)
          ELSE 0
        END,
        0
      )::numeric AS pending_to_date
    FROM scoped_sales s
    LEFT JOIN receipt_totals rt ON rt.sale_id = s.id
  ),
  ordered_receipts AS (
    SELECT e.*,
      s.total AS sale_total,
      COALESCE(s.shipping_amount, 0)::numeric AS sale_shipping,
      SUM(e.amount) OVER (
        PARTITION BY e.sale_id
        ORDER BY e.payment_date, e.created_at NULLS FIRST, e.event_id
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS cumulative_amount
    FROM receipt_events e
    LEFT JOIN public.sales s ON s.user_id = v_uid AND s.id = e.sale_id
  ),
  period_receipts AS (
    SELECT e.*,
      CASE
        WHEN e.sale_id IS NULL OR COALESCE(e.sale_total, 0) <= 0 THEN 0::numeric
        ELSE
          GREATEST(
            LEAST(e.sale_total, e.cumulative_amount) -
            LEAST(e.sale_total, e.cumulative_amount - e.amount),
            0
          ) * COALESCE(e.sale_shipping, 0) / e.sale_total
      END AS shipping_share
    FROM ordered_receipts e
    WHERE e.payment_date BETWEEN p_from AND p_to
  ),
  raw_items AS (
    SELECT s.id AS sale_id, s.date AS sale_date, s.created_at AS sale_created_at,
      s.total AS sale_total, s.report_shipping AS shipping,
      si.id AS sale_item_id, si.line_number,
      si.product_id_snapshot::text AS product_id,
      si.product_name_snapshot AS product_name,
      si.quantity,
      si.unit_price,
      COALESCE(si.discount_amount, 0)::numeric AS discount_amount,
      si.line_total AS snapshot_line_total,
      si.snapshot_source,
      true AS has_snapshot
    FROM scoped_sales s
    JOIN public.sale_items si
      ON si.user_id = s.user_id
     AND si.sale_id_snapshot = s.id
     AND si.reversed_at IS NULL

    UNION ALL

    SELECT s.id, s.date, s.created_at, s.total, s.report_shipping,
      NULL::uuid, item.line_number,
      NULLIF(item.value->>'productId', '') AS product_id,
      COALESCE(NULLIF(item.value->>'productName', ''), s.product_name) AS product_name,
      GREATEST(COALESCE(NULLIF(item.value->>'quantity', '')::integer, s.quantity, 1), 1),
      COALESCE(NULLIF(item.value->>'price', '')::numeric,
        NULLIF(item.value->>'unitPrice', '')::numeric, s.unit_price, 0),
      GREATEST(COALESCE(NULLIF(item.value->>'discount', '')::numeric,
        NULLIF(item.value->>'lineDiscount', '')::numeric, 0), 0)
        * GREATEST(COALESCE(NULLIF(item.value->>'quantity', '')::integer, s.quantity, 1), 1),
      NULL::numeric,
      'legacy_estimated'::text,
      false
    FROM scoped_sales s
    CROSS JOIN LATERAL (
      SELECT value, ordinality::integer AS line_number
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS elements(value, ordinality)
      UNION ALL
      SELECT jsonb_build_object(
        'productId', s.product_id,
        'productName', s.product_name,
        'quantity', s.quantity,
        'price', s.unit_price,
        'discount', 0
      ), 1
      WHERE jsonb_typeof(s.items) IS DISTINCT FROM 'array'
         OR jsonb_array_length(CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]'::jsonb END) = 0
    ) item
    WHERE NOT EXISTS (
      SELECT 1 FROM public.sale_items si
      WHERE si.user_id = s.user_id
        AND si.sale_id_snapshot = s.id
        AND si.reversed_at IS NULL
    )
  ),
  item_windows AS (
    SELECT i.*,
      (i.quantity * i.unit_price)::numeric AS subtotal,
      SUM(i.quantity * i.unit_price - i.discount_amount) OVER (PARTITION BY i.sale_id) AS base_total,
      SUM(i.snapshot_line_total) OVER (PARTITION BY i.sale_id) AS snapshot_total,
      COUNT(*) OVER (PARTITION BY i.sale_id) AS line_count,
      ROW_NUMBER() OVER (PARTITION BY i.sale_id ORDER BY i.line_number, i.product_name) AS line_rank
    FROM raw_items i
  ),
  item_parts AS (
    SELECT w.*,
      (w.sale_total - w.shipping - w.base_total)::numeric AS ticket_adjustment,
      CASE
        WHEN w.snapshot_line_total IS NOT NULL THEN 0::numeric
        WHEN w.base_total = 0 THEN
          CASE WHEN w.line_rank = 1 THEN w.sale_total - w.shipping - w.base_total ELSE 0 END
        ELSE ROUND((w.sale_total - w.shipping - w.base_total)
          * (w.subtotal - w.discount_amount) / w.base_total, 2)
      END AS rounded_adjustment_part
    FROM item_windows w
  ),
  item_reconciled AS (
    SELECT p.*,
      COALESCE(SUM(p.rounded_adjustment_part) OVER (
        PARTITION BY p.sale_id
        ORDER BY p.line_rank
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ), 0)::numeric AS previous_adjustment_parts,
      COALESCE(SUM(p.snapshot_line_total) OVER (PARTITION BY p.sale_id), 0)::numeric AS active_snapshot_total
    FROM item_parts p
  ),
  item_revenue AS (
    SELECT i.*,
      CASE
        WHEN i.snapshot_line_total IS NOT NULL THEN
          i.snapshot_line_total +
          CASE WHEN i.line_rank = i.line_count
            THEN (i.sale_total - i.shipping - i.active_snapshot_total)
            ELSE 0 END
        ELSE
          (i.subtotal - i.discount_amount) +
          CASE
            WHEN i.line_rank = i.line_count
              THEN i.ticket_adjustment - i.previous_adjustment_parts
            ELSE i.rounded_adjustment_part
          END
      END::numeric AS product_total
    FROM item_reconciled i
  ),
  line_costs AS (
    SELECT i.*,
      COALESCE(SUM(a.cost_share), 0)::numeric AS historical_cost,
      COALESCE(SUM(a.quantity), 0)::integer AS allocated_quantity,
      COUNT(a.id) AS allocation_count,
      COALESCE(BOOL_AND(a.allocation_source <> 'legacy_estimated'), false) AS non_estimated_cost
    FROM item_revenue i
    LEFT JOIN public.sale_item_allocations a
      ON i.sale_item_id IS NOT NULL
     AND a.user_id = v_uid
     AND a.sale_item_id = i.sale_item_id
     AND a.reversed_at IS NULL
    GROUP BY i.sale_id, i.sale_date, i.sale_created_at, i.sale_total, i.shipping,
      i.sale_item_id, i.line_number, i.product_id, i.product_name, i.quantity,
      i.unit_price, i.discount_amount, i.snapshot_line_total, i.snapshot_source,
      i.has_snapshot, i.subtotal, i.base_total, i.snapshot_total, i.line_count,
      i.line_rank, i.ticket_adjustment, i.rounded_adjustment_part,
      i.previous_adjustment_parts, i.active_snapshot_total, i.product_total
  ),
  allocation_owners AS (
    SELECT owner_rows.sale_item_id,
      jsonb_agg(jsonb_build_object('id', owner_rows.owner_id, 'name', owner_rows.owner_name)
        ORDER BY owner_rows.owner_name) AS holders
    FROM (
      SELECT a.sale_item_id,
        a.inventory_owner_id_snapshot::text AS owner_id,
        a.inventory_owner_name_snapshot AS owner_name
      FROM public.sale_item_allocations a
      WHERE a.user_id = v_uid AND a.reversed_at IS NULL
        AND EXISTS (
          SELECT 1 FROM line_costs line
          WHERE line.sale_item_id = a.sale_item_id
        )
      GROUP BY a.sale_item_id, a.inventory_owner_id_snapshot, a.inventory_owner_name_snapshot
    ) owner_rows
    GROUP BY owner_rows.sale_item_id
  ),
  product_rows AS (
    SELECT l.*,
      (l.allocation_count > 0
        AND l.allocated_quantity = l.quantity
        AND l.non_estimated_cost) AS cost_available,
      COALESCE(NULLIF(p.category_id, ''),
        CASE WHEN NULLIF(btrim(p.category), '') IS NOT NULL THEN 'name:' || lower(btrim(p.category)) END,
        'uncategorized') AS category_id,
      COALESCE(NULLIF(btrim(p.category), ''), c.name, 'Sin categoría') AS category_name,
      COALESCE(ao.holders,
        CASE WHEN p.inventory_owner_id IS NOT NULL THEN
          jsonb_build_array(jsonb_build_object(
            'id', p.inventory_owner_id::text,
            'name', COALESCE(owner.name, 'Titular')
          ))
        ELSE '[]'::jsonb END
      ) AS holders
    FROM line_costs l
    LEFT JOIN public.products p
      ON p.user_id = v_uid AND p.id::text = l.product_id
    LEFT JOIN public.categories c
      ON c.user_id = v_uid AND c.id::text = p.category_id
    LEFT JOIN public.inventory_owners owner
      ON owner.user_id = v_uid AND owner.id = p.inventory_owner_id
    LEFT JOIN allocation_owners ao ON ao.sale_item_id = l.sale_item_id
  ),
  ticket_costs AS (
    SELECT sale_id,
      BOOL_AND(cost_available) AS cost_complete,
      SUM(historical_cost) AS cost_of_goods,
      SUM(product_total) AS product_revenue
    FROM product_rows
    GROUP BY sale_id
  ),
  ticket_rows AS (
    SELECT sm.id,
      UPPER(LEFT(sm.id::text, 8)) AS ticket_number,
      to_char(sm.date, 'YYYY-MM-DD') AS date,
      COALESCE(NULLIF(sm.client, ''), 'Sin cliente') AS client,
      COALESCE(STRING_AGG(pr.product_name || ' ×' || pr.quantity::text, ' · ' ORDER BY pr.line_number), sm.product_name) AS product_name,
      COALESCE(SUM(pr.quantity), sm.quantity)::integer AS quantity,
      COALESCE(SUM(pr.subtotal), sm.quantity * sm.unit_price)::numeric AS subtotal,
      COALESCE(SUM(pr.discount_amount), 0)::numeric AS discount,
      (
        COALESCE(SUM(pr.product_total), sm.total - sm.report_shipping)
        - COALESCE(SUM(pr.subtotal - pr.discount_amount), 0)
      )::numeric AS adjustment,
      sm.report_shipping AS shipping,
      sm.total::numeric AS total,
      sm.collected_to_date AS collected,
      sm.pending_to_date AS pending,
      COALESCE(sm.payment_method, 'Sin especificar') AS payment_method,
      sm.status,
      sm.source
    FROM sale_money sm
    LEFT JOIN product_rows pr ON pr.sale_id = sm.id
    GROUP BY sm.id, sm.date, sm.client, sm.product_name, sm.quantity, sm.unit_price,
      sm.report_shipping, sm.total, sm.collected_to_date, sm.pending_to_date,
      sm.payment_method, sm.status, sm.source
  ),
  top_products AS (
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'productId', product_id,
        'productName', product_name,
        'quantity', quantity,
        'revenue', revenue,
        'grossProfit', gross_profit,
        'costAvailableCount', cost_available_count,
        'costMissingCount', cost_missing_count
      ) ORDER BY quantity DESC, revenue DESC
    ), '[]'::jsonb) AS data
    FROM (
      SELECT product_id, product_name,
        SUM(quantity)::integer AS quantity,
        ROUND(SUM(product_total), 2) AS revenue,
        CASE WHEN BOOL_AND(cost_available) THEN ROUND(SUM(product_total - historical_cost), 2) ELSE NULL END AS gross_profit,
        COUNT(*) FILTER (WHERE cost_available)::integer AS cost_available_count,
        COUNT(*) FILTER (WHERE NOT cost_available)::integer AS cost_missing_count
      FROM product_rows
      GROUP BY product_id, product_name
      ORDER BY SUM(quantity) DESC, SUM(product_total) DESC
    ) grouped_products
  ),
  kpi_values AS (
    SELECT
      COALESCE(SUM(sm.total), 0)::numeric AS total_sales,
      COUNT(*)::integer AS transaction_count,
      COUNT(*) FILTER (WHERE sm.status = 'Pagado')::integer AS paid_count,
      COUNT(*) FILTER (WHERE sm.pending_to_date > 0)::integer AS pending_count,
      COALESCE(SUM(sm.pending_to_date), 0)::numeric AS pending_amount,
      COALESCE(SUM(sm.collected_to_date), 0)::numeric AS collected_to_date,
      (SELECT COALESCE(SUM(pr.quantity), 0)::integer FROM product_rows pr) AS units_sold,
      COUNT(*) FILTER (WHERE tc.cost_complete)::integer AS cost_available_count,
      (COUNT(*) - COUNT(*) FILTER (WHERE tc.cost_complete))::integer AS cost_missing_count,
      COALESCE(SUM(tc.cost_of_goods) FILTER (WHERE tc.cost_complete), 0)::numeric AS cost_of_goods_sold,
      COALESCE(SUM(tc.product_revenue - tc.cost_of_goods) FILTER (WHERE tc.cost_complete), 0)::numeric AS gross_profit
    FROM sale_money sm
    LEFT JOIN ticket_costs tc ON tc.sale_id = sm.id
  ),
  expense_values AS (
    SELECT COALESCE(SUM(cf.amount), 0)::numeric AS expense_total
    FROM public.cash_flow cf
    WHERE cf.user_id = v_uid
      AND cf.date BETWEEN p_from AND p_to
      AND cf.type = 'Gasto'
      AND cf.status = 'Pagado'
  ),
  daily_values AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'date', to_char(d.d::date, 'YYYY-MM-DD'),
      'total', COALESCE(r.total, 0),
      'count', COALESCE(r.count, 0)
    ) ORDER BY d.d::date), '[]'::jsonb) AS data
    FROM generate_series(
      p_from::timestamp without time zone,
      p_to::timestamp without time zone,
      interval '1 day'
    ) AS d(d)
    LEFT JOIN (
      SELECT payment_date, SUM(amount) AS total, COUNT(*)::integer AS count
      FROM period_receipts
      GROUP BY payment_date
    ) r ON r.payment_date = d.d::date
  ),
  payment_values AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'paymentMethod', payment_method,
      'total', total,
      'count', count
    ) ORDER BY total DESC), '[]'::jsonb) AS data
    FROM (
      SELECT payment_method, SUM(amount) AS total, COUNT(*)::integer AS count
      FROM period_receipts
      GROUP BY payment_method
    ) p
  ),
  ticket_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', t.id,
      'ticketNumber', t.ticket_number,
      'date', t.date,
      'client', t.client,
      'productName', t.product_name,
      'quantity', t.quantity,
      'unitPrice', CASE WHEN t.quantity > 0 THEN ROUND(t.subtotal / t.quantity, 2) ELSE 0 END,
      'subtotal', t.subtotal,
      'discount', t.discount,
      'adjustment', t.adjustment,
      'shipping', t.shipping,
      'total', t.total,
      'collected', t.collected,
      'pending', t.pending,
      'paymentMethod', t.payment_method,
      'status', t.status,
      'source', t.source
    ) ORDER BY t.date DESC, t.id DESC), '[]'::jsonb) AS data
    FROM ticket_rows t
  ),
  products_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'saleId', sale_id,
      'ticketNumber', UPPER(LEFT(sale_id::text, 8)),
      'date', to_char(sale_date, 'YYYY-MM-DD'),
      'productId', product_id,
      'productName', product_name,
      'quantity', quantity,
      'unitPrice', unit_price,
      'subtotal', subtotal,
      'discount', discount_amount,
      'adjustment', product_total - (subtotal - discount_amount),
      'total', product_total,
      'cost', CASE WHEN cost_available THEN historical_cost ELSE NULL END,
      'grossProfit', CASE WHEN cost_available THEN product_total - historical_cost ELSE NULL END,
      'costAvailable', cost_available,
      'categoryId', category_id,
      'categoryName', category_name,
      'holders', holders
    ) ORDER BY sale_date DESC, sale_created_at DESC NULLS LAST, sale_id, line_number), '[]'::jsonb) AS data
    FROM product_rows
  ),
  receipts_json AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', e.event_id,
      'date', to_char(e.payment_date, 'YYYY-MM-DD'),
      'saleId', e.sale_id,
      'ticketNumber', CASE WHEN e.sale_id IS NULL THEN NULL ELSE UPPER(LEFT(e.sale_id::text, 8)) END,
      'paymentMethod', e.payment_method,
      'amount', e.amount,
      'description', e.description,
      'legacyFallback', e.legacy_fallback
    ) ORDER BY e.payment_date DESC, e.created_at DESC NULLS LAST, e.event_id), '[]'::jsonb) AS data
    FROM period_receipts e
  ),
  collection_values AS (
    SELECT COALESCE(SUM(amount), 0)::numeric AS collected_amount,
      COALESCE(SUM(shipping_share), 0)::numeric AS shipping_collected
    FROM period_receipts
  )
  SELECT jsonb_build_object(
    'kpis', jsonb_build_object(
      'totalSales', k.total_sales,
      'transactionCount', k.transaction_count,
      'paidCount', k.paid_count,
      'pendingCount', k.pending_count,
      'averageTicket', CASE WHEN k.transaction_count > 0 THEN ROUND(k.total_sales / k.transaction_count, 2) ELSE 0 END,
      'pendingAmount', k.pending_amount,
      'collectedAmount', c.collected_amount,
      'collectedToDate', k.collected_to_date,
      'unitsSold', k.units_sold,
      'costOfGoodsSold', k.cost_of_goods_sold,
      'grossProfit', k.gross_profit,
      'costAvailableCount', k.cost_available_count,
      'costMissingCount', k.cost_missing_count,
      'expenseTotal', e.expense_total,
      'netProfit', k.gross_profit - e.expense_total
    ),
    'shippingCollected', c.shipping_collected,
    'daily', d.data,
    'byPayment', p.data,
    'topProducts', tp.data,
    'sales', tj.data,
    'products', pj.data,
    'receipts', rj.data,
    'range', jsonb_build_object('from', to_char(p_from, 'YYYY-MM-DD'), 'to', to_char(p_to, 'YYYY-MM-DD'))
  )
  INTO v_result
  FROM kpi_values k
  CROSS JOIN expense_values e
  CROSS JOIN collection_values c
  CROSS JOIN daily_values d
  CROSS JOIN payment_values p
  CROSS JOIN top_products tp
  CROSS JOIN ticket_json tj
  CROSS JOIN products_json pj
  CROSS JOIN receipts_json rj;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.get_sales_report(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_report(date, date) TO authenticated;

COMMIT;
