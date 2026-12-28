-- Isolated teaching tests. These jobs have no contact, conversation, outbox or
-- dispatch references and cannot create business transactions.
BEGIN;
CREATE TABLE public.ai_teaching_simulations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  candidate_id uuid,
  candidate_text text,
  questions jsonb NOT NULL,
  current_rules jsonb NOT NULL,
  candidate_rules jsonb NOT NULL,
  source_versions jsonb NOT NULL,
  model text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','completed','failed','cancelled')),
  result jsonb,
  error_code text,
  worker_id uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner_uid,candidate_id) REFERENCES public.omni_agent_training_turns(owner_uid,id)
);
CREATE INDEX ai_teaching_simulations_queue ON public.ai_teaching_simulations(owner_uid,status,created_at);
ALTER TABLE public.ai_teaching_simulations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_teaching_simulations FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.ai_teaching_simulations TO service_role;

CREATE FUNCTION public.ai_teaching_simulation_manage(p_action text,p_id uuid DEFAULT NULL,
  p_candidate uuid DEFAULT NULL,p_questions jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); t omni_agent_training_turns%ROWTYPE;
  sim ai_teaching_simulations%ROWTYPE; current_rules jsonb; candidate_rules jsonb; versions jsonb; chosen_model text;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='create' THEN
    IF jsonb_typeof(p_questions) IS DISTINCT FROM 'array' OR jsonb_array_length(p_questions) NOT BETWEEN 1 AND 8
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_questions) q WHERE jsonb_typeof(q)<>'string'
        OR length(btrim(q#>>'{}')) NOT BETWEEN 2 AND 500) THEN RAISE EXCEPTION 'Conversación inválida'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
    IF (SELECT count(*) FROM ai_teaching_simulations WHERE owner_uid=own AND status IN ('queued','processing'))>=3
      THEN RAISE EXCEPTION 'Ya hay pruebas pendientes'; END IF;
    IF p_candidate IS NOT NULL THEN
      SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_candidate AND status='proposed';
      IF NOT FOUND OR t.proposal IS NULL THEN RAISE EXCEPTION 'Propuesta inválida'; END IF;
    END IF;
    SELECT coalesce(jsonb_agg(v.content ORDER BY v.created_at,v.id),'[]'),
      coalesce(jsonb_agg(jsonb_build_object('teaching_id',v.teaching_id,'version_id',v.id)
        ORDER BY v.created_at,v.id),'[]')
      INTO current_rules,versions FROM ai_teaching_assignments a JOIN ai_teaching_versions v
        ON (v.owner_uid,v.teaching_id,v.id)=(a.owner_uid,a.teaching_id,a.version_id)
      WHERE a.owner_uid=own AND a.destination='atencion';
    SELECT coalesce(jsonb_agg(v.content ORDER BY v.created_at,v.id),'[]') INTO candidate_rules
      FROM ai_teaching_assignments a JOIN ai_teaching_versions v
        ON (v.owner_uid,v.teaching_id,v.id)=(a.owner_uid,a.teaching_id,a.version_id)
      WHERE a.owner_uid=own AND a.destination='atencion' AND (t.replaces_id IS NULL OR v.id<>t.replaces_id);
    IF p_candidate IS NOT NULL THEN candidate_rules:=candidate_rules||jsonb_build_array(t.proposal);
    ELSE candidate_rules:=current_rules; END IF;
    SELECT agent_text_model INTO chosen_model FROM omni_settings WHERE owner_uid=own;
    INSERT INTO ai_teaching_simulations(owner_uid,candidate_id,candidate_text,questions,current_rules,candidate_rules,source_versions,model)
      VALUES(own,p_candidate,t.proposal,p_questions,current_rules,candidate_rules,versions,coalesce(chosen_model,'codex-luna'))
      RETURNING * INTO sim;
  ELSIF p_action IN ('get','cancel') THEN
    SELECT * INTO sim FROM ai_teaching_simulations WHERE owner_uid=own AND id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Prueba inválida'; END IF;
    IF p_action='cancel' AND sim.status IN ('queued','processing') THEN
      UPDATE ai_teaching_simulations SET status='cancelled',worker_id=NULL,lease_until=NULL,updated_at=now()
        WHERE id=sim.id RETURNING * INTO sim;
    END IF;
  ELSE RAISE EXCEPTION 'Acción inválida'; END IF;
  RETURN jsonb_build_object('id',sim.id,'status',sim.status,'result',sim.result,'error_code',sim.error_code,
    'model',sim.model,'source_versions',sim.source_versions,'candidate_id',sim.candidate_id);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) TO authenticated;

CREATE FUNCTION public.ai_teaching_simulation_worker(p_action text,p_owner uuid,p_worker uuid,
  p_id uuid DEFAULT NULL,p_result jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE sim ai_teaching_simulations%ROWTYPE; actual jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF p_action='claim' THEN
    UPDATE ai_teaching_simulations SET status=CASE WHEN attempts>=2 THEN 'failed' ELSE 'queued' END,
      error_code=CASE WHEN attempts>=2 THEN 'lease_expired' ELSE NULL END,worker_id=NULL,lease_until=NULL,updated_at=now()
      WHERE owner_uid=p_owner AND status='processing' AND lease_until<now();
    LOOP
      SELECT * INTO sim FROM ai_teaching_simulations WHERE owner_uid=p_owner AND status='queued'
        ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('teaching_id',v.teaching_id,'version_id',v.id)
        ORDER BY v.created_at,v.id),'[]') INTO actual FROM ai_teaching_assignments a JOIN ai_teaching_versions v
        ON (v.owner_uid,v.teaching_id,v.id)=(a.owner_uid,a.teaching_id,a.version_id)
        WHERE a.owner_uid=p_owner AND a.destination='atencion';
      IF actual IS NOT DISTINCT FROM sim.source_versions AND (sim.candidate_id IS NULL OR EXISTS(
        SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=p_owner AND id=sim.candidate_id
          AND status='proposed' AND proposal=sim.candidate_text)) THEN EXIT; END IF;
      UPDATE ai_teaching_simulations SET status='failed',error_code='sources_changed',updated_at=now() WHERE id=sim.id;
    END LOOP;
    UPDATE ai_teaching_simulations SET status='processing',worker_id=p_worker,attempts=attempts+1,
      lease_until=now()+interval '30 minutes',updated_at=now() WHERE id=sim.id;
    RETURN jsonb_build_object('id',sim.id,'questions',sim.questions,'current_rules',sim.current_rules,
      'candidate_rules',sim.candidate_rules,'source_versions',sim.source_versions,'model',sim.model);
  ELSIF p_action IN ('check','complete','fail') THEN
    SELECT * INTO sim FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=p_id
      AND worker_id=p_worker AND status='processing' AND lease_until>now() FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('teaching_id',v.teaching_id,'version_id',v.id)
      ORDER BY v.created_at,v.id),'[]') INTO actual FROM ai_teaching_assignments a JOIN ai_teaching_versions v
      ON (v.owner_uid,v.teaching_id,v.id)=(a.owner_uid,a.teaching_id,a.version_id)
      WHERE a.owner_uid=p_owner AND a.destination='atencion';
    IF p_action='check' THEN
      RETURN jsonb_build_object('valid',actual IS NOT DISTINCT FROM sim.source_versions AND
        (sim.candidate_id IS NULL OR EXISTS(SELECT 1 FROM omni_agent_training_turns
          WHERE owner_uid=p_owner AND id=sim.candidate_id AND status='proposed' AND proposal=sim.candidate_text)));
    END IF;
    IF p_action='complete' AND (actual IS DISTINCT FROM sim.source_versions OR
      (sim.candidate_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM omni_agent_training_turns
       WHERE owner_uid=p_owner AND id=sim.candidate_id AND status='proposed' AND proposal=sim.candidate_text))) THEN
      UPDATE ai_teaching_simulations SET status='failed',error_code='sources_changed',worker_id=NULL,
        lease_until=NULL,updated_at=now() WHERE id=sim.id;
    ELSIF p_action='complete' AND jsonb_typeof(p_result)='object' AND octet_length(p_result::text)<=60000 THEN
      UPDATE ai_teaching_simulations SET status='completed',result=p_result,worker_id=NULL,lease_until=NULL,
        updated_at=now() WHERE id=sim.id;
    ELSE
      UPDATE ai_teaching_simulations SET status='failed',error_code='generation_failed',worker_id=NULL,
        lease_until=NULL,updated_at=now() WHERE id=sim.id;
    END IF;
    RETURN '{"ok":true}'::jsonb;
  END IF;
  RAISE EXCEPTION 'Acción inválida';
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) TO service_role;

-- Apply the platform suspension guard to newly introduced tenant tables.
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_teaching_simulations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
COMMIT;
