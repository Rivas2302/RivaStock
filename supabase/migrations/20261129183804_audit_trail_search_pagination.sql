BEGIN;

CREATE INDEX IF NOT EXISTS audit_events_user_actor_created_idx
  ON public.audit_events (user_id, actor_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_user_entity_created_idx
  ON public.audit_events (user_id, entity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_user_action_created_idx
  ON public.audit_events (user_id, action, created_at DESC);

CREATE OR REPLACE FUNCTION public.get_audit_event_facets()
RETURNS TABLE (facet_type text, facet_value text, facet_label text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH owned_events AS MATERIALIZED (
    SELECT actor_uid, action, entity_type, metadata, created_at
    FROM public.audit_events
    WHERE user_id = auth.uid()
  ),
  actors AS (
    SELECT
      actor_uid::text AS facet_value,
      COALESCE(
        MAX(NULLIF(metadata ->> 'actorDisplayName', '')),
        MAX(NULLIF(metadata ->> 'actor_display_name', '')),
        MAX(NULLIF(metadata ->> 'actorName', '')),
        MAX(NULLIF(metadata ->> 'actor_name', '')),
        actor_uid::text
      ) AS facet_label
    FROM owned_events
    WHERE actor_uid IS NOT NULL
    GROUP BY actor_uid
  )
  SELECT 'actor', actors.facet_value, actors.facet_label FROM actors
  UNION ALL
  SELECT 'action', action, action FROM owned_events GROUP BY action
  UNION ALL
  SELECT 'entity', entity_type, entity_type FROM owned_events GROUP BY entity_type
  UNION ALL
  SELECT 'range', 'from', MIN(created_at)::text FROM owned_events HAVING COUNT(*) > 0
  UNION ALL
  SELECT 'range', 'to', MAX(created_at)::text FROM owned_events HAVING COUNT(*) > 0;
$$;

CREATE OR REPLACE FUNCTION public.search_audit_events(
  p_search text DEFAULT NULL,
  p_entity_type text DEFAULT NULL,
  p_action text DEFAULT NULL,
  p_actor_uid uuid DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_include_details boolean DEFAULT false
)
RETURNS TABLE (
  id uuid,
  actor_uid uuid,
  actor_name text,
  action text,
  entity_type text,
  entity_id text,
  source_type text,
  source_id text,
  created_at timestamptz,
  subject text,
  changes jsonb,
  change_count integer,
  detail_state text,
  operation_id text,
  metadata jsonb,
  total_count bigint,
  range_from timestamptz,
  range_to timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH filtered AS MATERIALIZED (
    SELECT
      event.id,
      event.actor_uid,
      event.action,
      event.entity_type,
      event.entity_id,
      event.created_at,
      event.metadata,
      COUNT(*) OVER () AS total_count,
      MIN(event.created_at) OVER () AS range_from,
      MAX(event.created_at) OVER () AS range_to
    FROM public.audit_events AS event
    WHERE event.user_id = auth.uid()
      AND (NULLIF(BTRIM(p_entity_type), '') IS NULL OR event.entity_type = p_entity_type)
      AND (NULLIF(BTRIM(p_action), '') IS NULL OR event.action = p_action)
      AND (p_actor_uid IS NULL OR event.actor_uid = p_actor_uid)
      AND (p_from IS NULL OR event.created_at >= p_from)
      AND (p_to IS NULL OR event.created_at < p_to)
      AND (
        NULLIF(BTRIM(p_search), '') IS NULL
        OR POSITION(
          LOWER(BTRIM(p_search)) IN LOWER(CONCAT_WS(
            ' ', event.action, event.entity_type, event.entity_id, event.actor_uid::text, event.metadata::text
          ))
        ) > 0
      )
  ),
  page AS MATERIALIZED (
    SELECT *
    FROM filtered
    ORDER BY created_at DESC, id DESC
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 500))
    OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  )
  SELECT
    page.id,
    page.actor_uid,
    COALESCE(
      NULLIF(page.metadata ->> 'actorDisplayName', ''),
      NULLIF(page.metadata ->> 'actor_display_name', ''),
      NULLIF(page.metadata ->> 'actorName', ''),
      NULLIF(page.metadata ->> 'actor_name', '')
    ) AS actor_name,
    page.action,
    page.entity_type,
    page.entity_id,
    CASE
      WHEN page.entity_type IN ('cash_flow', 'customer_transactions')
        AND COALESCE(
          NULLIF(page.metadata #>> '{after,sale_id}', ''),
          NULLIF(page.metadata #>> '{after,saleId}', ''),
          NULLIF(page.metadata #>> '{before,sale_id}', ''),
          NULLIF(page.metadata #>> '{before,saleId}', '')
        ) IS NOT NULL THEN 'sales'
      ELSE page.entity_type
    END AS source_type,
    CASE
      WHEN page.entity_type IN ('cash_flow', 'customer_transactions') THEN COALESCE(
        NULLIF(page.metadata #>> '{after,sale_id}', ''),
        NULLIF(page.metadata #>> '{after,saleId}', ''),
        NULLIF(page.metadata #>> '{before,sale_id}', ''),
        NULLIF(page.metadata #>> '{before,saleId}', ''),
        page.entity_id
      )
      ELSE page.entity_id
    END AS source_id,
    page.created_at,
    COALESCE(
      NULLIF(page.metadata #>> '{after,name}', ''),
      NULLIF(page.metadata #>> '{after,product_name}', ''),
      NULLIF(page.metadata #>> '{after,productName}', ''),
      NULLIF(page.metadata #>> '{after,description}', ''),
      NULLIF(page.metadata #>> '{after,client}', ''),
      NULLIF(page.metadata #>> '{after,customer_name}', ''),
      NULLIF(page.metadata #>> '{after,customerName}', ''),
      NULLIF(page.metadata #>> '{after,supplier_name}', ''),
      NULLIF(page.metadata #>> '{after,supplierName}', ''),
      NULLIF(page.metadata #>> '{after,items,0,product_name}', ''),
      NULLIF(page.metadata #>> '{after,items,0,productName}', ''),
      NULLIF(page.metadata #>> '{after,items,0,name}', ''),
      NULLIF(page.metadata #>> '{before,name}', ''),
      NULLIF(page.metadata #>> '{before,product_name}', ''),
      NULLIF(page.metadata #>> '{before,productName}', ''),
      NULLIF(page.metadata #>> '{before,description}', ''),
      NULLIF(page.metadata #>> '{before,client}', ''),
      NULLIF(page.metadata #>> '{before,customer_name}', ''),
      NULLIF(page.metadata #>> '{before,customerName}', ''),
      NULLIF(page.metadata #>> '{before,supplier_name}', ''),
      NULLIF(page.metadata #>> '{before,supplierName}', ''),
      NULLIF(page.metadata #>> '{before,items,0,product_name}', ''),
      NULLIF(page.metadata #>> '{before,items,0,productName}', ''),
      NULLIF(page.metadata #>> '{before,items,0,name}', '')
    ) AS subject,
    change_data.changes,
    change_data.change_count,
    CASE
      WHEN page.action = 'update' AND jsonb_typeof(page.metadata -> 'before') = 'object'
        AND jsonb_typeof(page.metadata -> 'after') = 'object'
        THEN CASE WHEN change_data.change_count > 0 THEN 'changed' ELSE 'unchanged' END
      WHEN page.action = 'insert' AND jsonb_typeof(page.metadata -> 'after') = 'object' THEN 'inserted'
      WHEN page.action = 'delete' AND jsonb_typeof(page.metadata -> 'before') = 'object' THEN 'deleted'
      ELSE 'missing'
    END AS detail_state,
    COALESCE(
      NULLIF(page.metadata ->> 'operation_id', ''),
      NULLIF(page.metadata ->> 'operationId', ''),
      NULLIF(page.metadata ->> 'batch_id', ''),
      NULLIF(page.metadata ->> 'batchId', ''),
      NULLIF(page.metadata ->> 'command_id', ''),
      NULLIF(page.metadata ->> 'commandId', '')
    ) AS operation_id,
    CASE WHEN p_include_details THEN page.metadata ELSE NULL::jsonb END AS metadata,
    page.total_count,
    page.range_from,
    page.range_to
  FROM page
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(
        jsonb_agg(
          jsonb_build_object('field', differences.field, 'before', differences.before_value, 'after', differences.after_value)
          ORDER BY differences.priority, differences.field
        ) FILTER (WHERE differences.row_number <= 3),
        '[]'::jsonb
      ) AS changes,
      COALESCE(MAX(differences.total_count), 0)::integer AS change_count
    FROM (
      SELECT
        changed.field,
        changed.before_value,
        changed.after_value,
        CASE WHEN changed.field IN ('stock', 'quantity', 'sale_price', 'salePrice', 'purchase_price', 'purchasePrice') THEN 0 ELSE 1 END AS priority,
        ROW_NUMBER() OVER (
          ORDER BY CASE WHEN changed.field IN ('stock', 'quantity', 'sale_price', 'salePrice', 'purchase_price', 'purchasePrice') THEN 0 ELSE 1 END,
            changed.field
        ) AS row_number,
        COUNT(*) OVER () AS total_count
      FROM (
        SELECT
          COALESCE(before_field.key, after_field.key) AS field,
          before_field.value AS before_value,
          after_field.value AS after_value
        FROM jsonb_each(CASE WHEN jsonb_typeof(page.metadata -> 'before') = 'object' THEN page.metadata -> 'before' ELSE '{}'::jsonb END) AS before_field
        FULL JOIN jsonb_each(CASE WHEN jsonb_typeof(page.metadata -> 'after') = 'object' THEN page.metadata -> 'after' ELSE '{}'::jsonb END) AS after_field
          ON after_field.key = before_field.key
      ) AS changed
      WHERE changed.before_value IS DISTINCT FROM changed.after_value
        AND changed.field NOT IN ('id', 'user_id', 'owner_uid', 'created_at', 'updated_at')
        AND changed.field NOT ILIKE '%image%'
        AND COALESCE(changed.before_value::text, '') NOT LIKE '%data:image/%'
        AND COALESCE(changed.after_value::text, '') NOT LIKE '%data:image/%'
    ) AS differences
  ) AS change_data;
$$;

REVOKE ALL ON FUNCTION public.get_audit_event_facets() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.search_audit_events(text, text, text, uuid, timestamptz, timestamptz, integer, integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_audit_event_facets() TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_audit_events(text, text, text, uuid, timestamptz, timestamptz, integer, integer, boolean) TO authenticated;

COMMIT;
