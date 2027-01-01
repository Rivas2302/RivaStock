-- Operational measurements only. No message text or customer identifiers are stored.
-- A pending model call is current only while its conversation version still matches.
CREATE FUNCTION public.ai_omni_turn_current(p_owner uuid,p_worker uuid,p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM omni_suggestions s
    JOIN omni_conversations c ON c.id=s.conversation_id AND c.owner_uid=s.owner_uid
    JOIN ai_bridge_devices d ON d.id=s.worker_id AND d.user_id=s.owner_uid AND d.revoked_at IS NULL
    WHERE s.id=p_id AND s.owner_uid=p_owner AND s.worker_id=p_worker
      AND s.status='processing' AND s.lease_until>now() AND c.control='suggest' AND c.version=s.version
  )
$$;
REVOKE ALL ON FUNCTION public.ai_omni_turn_current(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_turn_current(uuid,uuid,uuid) TO service_role;

CREATE TABLE public.omni_turn_performance (
  suggestion_id uuid PRIMARY KEY REFERENCES public.omni_suggestions(id) ON DELETE CASCADE,
  owner_uid uuid NOT NULL,
  received_at timestamptz NOT NULL,
  measured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  provider_accepted_at timestamptz,
  last_provider_accepted_at timestamptz,
  stages_ms jsonb NOT NULL DEFAULT '{}'::jsonb,
  usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  inference_calls integer,
  effort text,
  context_bytes integer
);
ALTER TABLE public.omni_turn_performance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_turn_performance FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.omni_turn_performance TO service_role;
CREATE INDEX omni_turn_performance_owner_received_idx
  ON public.omni_turn_performance(owner_uid, received_at DESC);

CREATE FUNCTION public.ai_omni_performance_record(p_owner uuid,p_worker uuid,p_id uuid,p_data jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; stages jsonb:='{}'; counters jsonb:='{}'; k text; v jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RETURN false; END IF;
  SELECT * INTO s FROM omni_suggestions WHERE id=p_id AND owner_uid=p_owner
    AND worker_id=p_worker AND status='processing' AND lease_until>now();
  IF NOT FOUND OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  IF jsonb_typeof(p_data->'stages_ms')='object' THEN
    FOR k,v IN SELECT key,value FROM jsonb_each(p_data->'stages_ms') LOOP
      IF k IN ('memory','semantic_plan','semantic_plan_escalated','embedding','retrieval',
        'scope_and_generation','scope_save','provider','inference_queue','complete')
        AND jsonb_typeof(v)='number' AND v::text ~ '^[0-9]{1,8}$' AND (v::text)::numeric<=3600000
      THEN stages:=stages||jsonb_build_object(k,v); END IF;
    END LOOP;
  END IF;
  IF jsonb_typeof(p_data->'provider_usage')='object' THEN
    FOR k,v IN SELECT key,value FROM jsonb_each(p_data->'provider_usage') LOOP
      IF k IN ('input_tokens','cached_input_tokens','cache_write_input_tokens','output_tokens','reasoning_output_tokens')
        AND jsonb_typeof(v)='number' AND v::text ~ '^[0-9]{1,9}$'
      THEN counters:=counters||jsonb_build_object(k,v); END IF;
    END LOOP;
  END IF;
  INSERT INTO omni_turn_performance(suggestion_id,owner_uid,received_at,stages_ms,usage,inference_calls,effort,context_bytes)
  VALUES(s.id,p_owner,s.window_started_at,stages,counters,
    CASE WHEN p_data->>'inference_calls' ~ '^[0-9]{1,2}$' THEN (p_data->>'inference_calls')::integer END,
    CASE WHEN p_data->>'effort' IN ('low','medium','high','xhigh','adaptive') THEN p_data->>'effort' END,
    CASE WHEN p_data->>'context_bytes' ~ '^[0-9]{1,8}$' THEN (p_data->>'context_bytes')::integer END)
  ON CONFLICT(suggestion_id) DO UPDATE SET stages_ms=excluded.stages_ms,usage=excluded.usage,
    inference_calls=excluded.inference_calls,effort=excluded.effort,context_bytes=excluded.context_bytes,
    measured_at=clock_timestamp();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ai_omni_performance_record(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_performance_record(uuid,uuid,uuid,jsonb) TO service_role;

-- The provider accepted the actual outbound request. Delivery receipts remain
-- subject to each channel's separate delivery status.
CREATE FUNCTION public.omni_record_provider_acceptance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; accepted timestamptz:=clock_timestamp();
BEGIN
  IF NEW.status='accepted' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.auto_suggestion_id IS NOT NULL THEN
    SELECT * INTO s FROM omni_suggestions WHERE id=NEW.auto_suggestion_id AND owner_uid=NEW.owner_uid;
    IF FOUND THEN
      INSERT INTO omni_turn_performance(suggestion_id,owner_uid,received_at,provider_accepted_at,last_provider_accepted_at)
      VALUES(s.id,s.owner_uid,s.window_started_at,accepted,accepted)
      ON CONFLICT(suggestion_id) DO UPDATE SET
        provider_accepted_at=coalesce(omni_turn_performance.provider_accepted_at,excluded.provider_accepted_at),
        last_provider_accepted_at=excluded.last_provider_accepted_at;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.omni_record_provider_acceptance() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER omni_provider_acceptance_timing AFTER UPDATE OF status ON public.omni_outbox
  FOR EACH ROW EXECUTE FUNCTION public.omni_record_provider_acceptance();
