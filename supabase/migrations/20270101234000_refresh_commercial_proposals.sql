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
    IF existing.action_state='confirmed' THEN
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
