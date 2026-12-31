-- Replay previously reviewed corrections against a proposed policy before it can
-- become active. Jobs use the existing isolated simulation worker and never dispatch.
BEGIN;
ALTER TABLE ai_teaching_simulations ADD COLUMN regression_replay boolean NOT NULL DEFAULT false;
CREATE INDEX ai_teaching_replay_budget ON ai_teaching_simulations(owner_uid,created_at)
  WHERE regression_replay;
CREATE TABLE ai_teaching_regression_batches (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL,
  base_simulation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,candidate_id),
  FOREIGN KEY(owner_uid,candidate_id) REFERENCES omni_agent_training_turns(owner_uid,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_uid,base_simulation_id) REFERENCES ai_teaching_simulations(owner_uid,id) ON DELETE CASCADE
);
CREATE TABLE ai_teaching_regression_checks (
  owner_uid uuid NOT NULL,
  candidate_id uuid NOT NULL,
  prior_candidate_id uuid NOT NULL,
  simulation_id uuid,
  expected_phrase text NOT NULL,
  questions jsonb NOT NULL,
  PRIMARY KEY(owner_uid,candidate_id,prior_candidate_id),
  FOREIGN KEY(owner_uid,candidate_id) REFERENCES ai_teaching_regression_batches(owner_uid,candidate_id) ON DELETE CASCADE,
  FOREIGN KEY(owner_uid,simulation_id) REFERENCES ai_teaching_simulations(owner_uid,id)
);
ALTER TABLE ai_teaching_regression_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_teaching_regression_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_teaching_regression_batches,ai_teaching_regression_checks FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_teaching_regression_batches,ai_teaching_regression_checks TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_teaching_regression_batches
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_teaching_regression_checks
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');

ALTER FUNCTION ai_teaching_regression_manage(text,uuid,uuid,text) RENAME TO ai_teaching_regression_manage_before_replay;
REVOKE ALL ON FUNCTION ai_teaching_regression_manage_before_replay(text,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION ai_teaching_regression_manage(p_action text,p_candidate uuid,p_simulation uuid DEFAULT NULL,
  p_expected text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); result jsonb; base uuid; checks jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='review' THEN
    result:=ai_teaching_regression_manage_before_replay(p_action,p_candidate,p_simulation,p_expected);
    INSERT INTO ai_teaching_regression_batches(owner_uid,candidate_id,base_simulation_id)
      VALUES(own,p_candidate,p_simulation)
      ON CONFLICT(owner_uid,candidate_id) DO UPDATE SET base_simulation_id=EXCLUDED.base_simulation_id,created_at=now();
    UPDATE ai_teaching_simulations SET status='cancelled',worker_id=NULL,lease_until=NULL,updated_at=now()
      WHERE owner_uid=own AND status IN ('queued','processing') AND id IN (
        SELECT simulation_id FROM ai_teaching_regression_checks WHERE owner_uid=own AND candidate_id=p_candidate);
    DELETE FROM ai_teaching_regression_checks WHERE owner_uid=own AND candidate_id=p_candidate;
    INSERT INTO ai_teaching_regression_checks(owner_uid,candidate_id,prior_candidate_id,expected_phrase,questions)
      SELECT own,p_candidate,r.candidate_id,r.expected_phrase,s.questions
      FROM ai_teaching_regressions r JOIN ai_teaching_simulations s ON (s.owner_uid,s.id)=(r.owner_uid,r.simulation_id)
      JOIN omni_agent_training_turns t ON (t.owner_uid,t.id)=(r.owner_uid,r.candidate_id)
      JOIN omni_agent_training_turns candidate ON (candidate.owner_uid,candidate.id)=(own,p_candidate)
      WHERE r.owner_uid=own AND t.status='approved' AND r.candidate_id<>p_candidate
        AND r.candidate_id IS DISTINCT FROM candidate.replaces_id;
    RETURN result;
  ELSIF p_action='get' THEN
    result:=ai_teaching_regression_manage_before_replay(p_action,p_candidate,p_simulation,p_expected);
    SELECT base_simulation_id INTO base FROM ai_teaching_regression_batches WHERE owner_uid=own AND candidate_id=p_candidate;
    SELECT coalesce(jsonb_agg(jsonb_build_object('prior_candidate_id',c.prior_candidate_id,
      'simulation_id',c.simulation_id,'status',CASE WHEN s.status='completed' THEN
        CASE WHEN ai_teaching_regression_valid(own,s.id,p_candidate)
          AND jsonb_typeof(s.result->'candidate')='array'
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.result->'candidate')='array'
            THEN s.result->'candidate' ELSE '[]'::jsonb END) x
            WHERE strpos(lower(coalesce(x->>'answer','')),lower(c.expected_phrase))>0)
          THEN 'passed' ELSE 'failed' END ELSE coalesce(s.status,'queued') END)
      ORDER BY c.prior_candidate_id),'[]')
      INTO checks FROM ai_teaching_regression_checks c LEFT JOIN ai_teaching_simulations s
        ON (s.owner_uid,s.id)=(c.owner_uid,c.simulation_id)
      WHERE c.owner_uid=own AND c.candidate_id=p_candidate;
    IF result IS NULL THEN RETURN NULL; END IF;
    RETURN result||jsonb_build_object('batch_ready',base IS NOT NULL AND base::text=result->>'simulation_id','checks',checks);
  END IF;
  RETURN ai_teaching_regression_manage_before_replay(p_action,p_candidate,p_simulation,p_expected);
END $$;
REVOKE ALL ON FUNCTION ai_teaching_regression_manage(text,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_teaching_regression_manage(text,uuid,uuid,text) TO authenticated;

ALTER FUNCTION omni_training_manage(text,text,uuid) RENAME TO omni_training_manage_before_replay;
REVOKE ALL ON FUNCTION omni_training_manage_before_replay(text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); t omni_agent_training_turns%ROWTYPE; base uuid; c record;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='approve' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
    SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_id;
    IF FOUND AND t.status='proposed' AND (t.replaces_id IS NOT NULL OR t.source_suggestion_id IS NOT NULL OR t.restored_from_id IS NOT NULL) THEN
      SELECT base_simulation_id INTO base FROM ai_teaching_regression_batches WHERE owner_uid=own AND candidate_id=p_id;
      IF base IS NULL THEN RAISE EXCEPTION 'Revisá la prueba para preparar las regresiones'; END IF;
      FOR c IN SELECT r.*,s.result FROM ai_teaching_regression_checks r LEFT JOIN ai_teaching_simulations s
        ON (s.owner_uid,s.id)=(r.owner_uid,r.simulation_id) WHERE r.owner_uid=own AND r.candidate_id=p_id
      LOOP
        IF c.simulation_id IS NULL OR NOT ai_teaching_regression_valid(own,c.simulation_id,p_id)
          OR jsonb_typeof(c.result->'candidate') IS DISTINCT FROM 'array'
          OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.result->'candidate')='array'
            THEN c.result->'candidate' ELSE '[]'::jsonb END) x
            WHERE strpos(lower(coalesce(x->>'answer','')),lower(c.expected_phrase))>0)
          THEN RAISE EXCEPTION 'Hay regresiones pendientes o fallidas. Revisá las pruebas antes de aprobar.'; END IF;
      END LOOP;
    END IF;
  END IF;
  RETURN omni_training_manage_before_replay(p_action,p_text,p_id);
END $$;
REVOKE ALL ON FUNCTION omni_training_manage(text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION omni_training_manage(text,text,uuid) TO authenticated;

ALTER FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_worker_before_replay;
REVOKE ALL ON FUNCTION ai_teaching_simulation_worker_before_replay(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION ai_teaching_simulation_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,
  p_result jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE job record; base ai_teaching_simulations%ROWTYPE; new_id uuid; claimed jsonb; replay boolean;
BEGIN
  IF p_action='claim' AND EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,885));
    -- Bound the active queue and daily replay cost. Foreground simulations retain priority.
    IF (SELECT count(*) FROM ai_teaching_simulations WHERE owner_uid=p_owner AND status IN ('queued','processing'))<3
      AND (SELECT count(*) FROM ai_teaching_simulations
        WHERE owner_uid=p_owner AND regression_replay AND created_at>now()-interval '24 hours')<20 THEN
      SELECT c.*,b.base_simulation_id INTO job FROM ai_teaching_regression_checks c
        JOIN ai_teaching_regression_batches b USING(owner_uid,candidate_id)
        JOIN ai_teaching_regressions r ON (r.owner_uid,r.candidate_id,r.simulation_id)=(b.owner_uid,b.candidate_id,b.base_simulation_id)
        WHERE c.owner_uid=p_owner AND c.simulation_id IS NULL
          AND ai_teaching_regression_valid(p_owner,b.base_simulation_id,c.candidate_id)
        ORDER BY b.created_at,c.prior_candidate_id LIMIT 1 FOR UPDATE OF c SKIP LOCKED;
      IF FOUND THEN
        SELECT * INTO base FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=job.base_simulation_id;
        INSERT INTO ai_teaching_simulations(owner_uid,candidate_id,candidate_text,questions,current_rules,candidate_rules,source_versions,model,regression_replay)
          VALUES(p_owner,job.candidate_id,base.candidate_text,job.questions,base.current_rules,base.candidate_rules,base.source_versions,base.model,true)
          RETURNING id INTO new_id;
        UPDATE ai_teaching_regression_checks SET simulation_id=new_id
          WHERE owner_uid=p_owner AND candidate_id=job.candidate_id AND prior_candidate_id=job.prior_candidate_id;
      END IF;
    END IF;
  END IF;
  claimed:=ai_teaching_simulation_worker_before_replay(p_action,p_owner,p_worker,p_id,p_result);
  IF p_action='claim' AND claimed IS NOT NULL THEN
    SELECT regression_replay INTO replay FROM ai_teaching_simulations
      WHERE owner_uid=p_owner AND id=(claimed->>'id')::uuid;
    IF replay THEN RETURN claimed||jsonb_build_object('regression_replay',true); END IF;
  END IF;
  RETURN claimed;
END $$;
REVOKE ALL ON FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
