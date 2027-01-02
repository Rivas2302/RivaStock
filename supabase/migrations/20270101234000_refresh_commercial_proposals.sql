-- Refresh commercial proposals when the underlying inventory or expiry changes.
-- Preserve idempotency for a confirmed request in the same job.
CREATE OR REPLACE FUNCTION public.ai_action_propose(
  p_owner uuid, p_job_id uuid, p_chat_id uuid, p_action_key text, p_params jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  existing ai_action_requests%ROWTYPE;
  preview jsonb;
BEGIN
  PERFORM 1 FROM ai_jobs WHERE id=p_job_id AND user_id=p_owner AND chat_id=p_chat_id
    AND status='processing' AND provider='codex' AND cancel_requested_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La conversación ya no está activa'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_chat_id::text));
  SELECT * INTO existing FROM ai_action_requests WHERE user_id=p_owner AND job_id=p_job_id
    AND chat_id=p_chat_id AND action_key=p_action_key AND params=p_params
    ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    IF existing.action_state='confirmed' AND p_action_key NOT IN ('quote.create','order.create') THEN
      RETURN jsonb_build_object('request_id',existing.id,'expires_at',existing.expires_at,'estado',existing.action_state);
    END IF;
    IF existing.action_state='pending' AND existing.expires_at>now() THEN
      IF p_action_key IN ('quote.create','order.create') THEN
        preview:=ai_action_preview(p_owner,p_action_key,p_params);
        IF existing.draft_content->'after' IS NOT DISTINCT FROM preview->'despues'
          AND existing.draft_content->'count' IS NOT DISTINCT FROM preview->'cantidad' THEN
          RETURN jsonb_build_object('request_id',existing.id,'expires_at',existing.expires_at,'estado',existing.action_state);
        END IF;
      ELSE
        RETURN jsonb_build_object('request_id',existing.id,'expires_at',existing.expires_at,'estado',existing.action_state);
      END IF;
      UPDATE ai_action_requests SET action_state='cancelled',updated_at=now() WHERE id=existing.id;
    ELSIF existing.action_state='pending' THEN
      UPDATE ai_action_requests SET action_state='expired',updated_at=now() WHERE id=existing.id;
    END IF;
  END IF;
  RETURN ai_action_propose_before_workspace(p_owner,p_job_id,p_chat_id,p_action_key,p_params);
END $function$;

-- Revalidate the catalog at the delivery boundary, including photo identity.
ALTER FUNCTION public.ai_omni_semantic_finish(text,uuid,uuid,uuid,jsonb)
  RENAME TO ai_omni_semantic_finish_before_catalog_check;
REVOKE ALL ON FUNCTION public.ai_omni_semantic_finish_before_catalog_check(text,uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_omni_semantic_finish(p_action text,p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE products_snapshot jsonb;
BEGIN
  IF p_action='complete' AND public.ai_omni_turn_current(p_owner,p_worker,p_id) THEN
    SELECT sources->'products' INTO products_snapshot FROM omni_suggestions
      WHERE id=p_id AND owner_uid=p_owner AND worker_id=p_worker FOR UPDATE;
    IF jsonb_typeof(products_snapshot)='array' THEN
      PERFORM 1 FROM products p WHERE p.user_id=p_owner AND EXISTS
        (SELECT 1 FROM jsonb_array_elements(products_snapshot) x WHERE x->>'id'=p.id::text)
        ORDER BY p.id FOR SHARE;
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(products_snapshot) x
        LEFT JOIN products p ON p.id::text=x->>'id' AND p.user_id=p_owner
        WHERE p.id IS NULL OR coalesce(p.catalog_only,false) OR coalesce(CASE WHEN coalesce((SELECT holdings_enabled FROM inventory_operation_settings
              WHERE user_id=p_owner),false) THEN (SELECT h.stock FROM inventory_holdings h
              WHERE h.user_id=p_owner AND h.product_id=p.id AND h.inventory_owner_id=p.inventory_owner_id AND h.active)
            ELSE p.stock END,0)<=0
          OR to_jsonb(p.sale_price) IS DISTINCT FROM x->'price'
          OR left(p.name,140) IS DISTINCT FROM x->>'name'
          OR coalesce(to_jsonb(omni_agent_photo(p_owner,p.id,p.sale_price)),'null'::jsonb)
             IS DISTINCT FROM coalesce(x->'imageUrl','null'::jsonb)
      ) THEN
        UPDATE omni_suggestions SET status='pending',answer=NULL,worker_id=NULL,lease_until=NULL,
          available_at=now() WHERE id=p_id AND owner_uid=p_owner AND worker_id=p_worker;
        RETURN jsonb_build_object('ok',false,'reason','catalog_changed');
      END IF;
    END IF;
  END IF;
  RETURN public.ai_omni_semantic_finish_before_catalog_check(p_action,p_owner,p_worker,p_id,p_payload);
END $$;
REVOKE ALL ON FUNCTION public.ai_omni_semantic_finish(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_semantic_finish(text,uuid,uuid,uuid,jsonb) TO service_role;
