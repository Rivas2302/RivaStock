-- Owner-reviewed regression evidence for corrections and restored teachings.
BEGIN;
ALTER TABLE ai_teaching_simulations ADD CONSTRAINT ai_simulation_owner_identity UNIQUE(owner_uid,id);
CREATE TABLE ai_teaching_regressions (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL,
  simulation_id uuid NOT NULL,
  expected_phrase text NOT NULL CHECK(length(btrim(expected_phrase)) BETWEEN 2 AND 160),
  reviewed_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,candidate_id),
  FOREIGN KEY(owner_uid,candidate_id) REFERENCES omni_agent_training_turns(owner_uid,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_uid,simulation_id) REFERENCES ai_teaching_simulations(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE ai_teaching_regressions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_teaching_regressions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_teaching_regressions TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_teaching_regressions
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION ai_teaching_regression_valid(p_owner uuid,p_sim uuid,p_candidate uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE s ai_teaching_simulations%ROWTYPE; versions jsonb; skills jsonb; model_name text;
BEGIN
  SELECT * INTO s FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=p_sim
    AND candidate_id=p_candidate AND status='completed';
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=p_owner
    AND id=p_candidate AND status='proposed' AND proposal=s.candidate_text) THEN RETURN false; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('teaching_id',v.teaching_id,'version_id',v.id)
    ORDER BY v.created_at,v.id),'[]') INTO versions FROM ai_teaching_assignments a JOIN ai_teaching_versions v
    ON (v.owner_uid,v.teaching_id,v.id)=(a.owner_uid,a.teaching_id,a.version_id)
    WHERE a.owner_uid=p_owner AND a.destination='atencion';
  SELECT coalesce(jsonb_agg(ai_skill_select(p_owner,'atencion',q#>>'{}',NULL) ORDER BY n),'[]')
    INTO skills FROM jsonb_array_elements(s.questions) WITH ORDINALITY x(q,n);
  SELECT agent_text_model INTO model_name FROM omni_settings WHERE owner_uid=p_owner;
  RETURN versions IS NOT DISTINCT FROM s.source_versions AND skills IS NOT DISTINCT FROM s.skill_snapshot
    AND coalesce(model_name,'codex-luna')=s.model;
END $$;
REVOKE ALL ON FUNCTION ai_teaching_regression_valid(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION ai_teaching_regression_manage(p_action text,p_candidate uuid,p_simulation uuid DEFAULT NULL,
  p_expected text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); actor uuid:=auth.uid(); r ai_teaching_regressions%ROWTYPE;
  s ai_teaching_simulations%ROWTYPE; valid boolean;
BEGIN
  IF own IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='get' THEN
    SELECT * INTO r FROM ai_teaching_regressions WHERE owner_uid=own AND candidate_id=p_candidate;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('simulation_id',r.simulation_id,'expected',r.expected_phrase,
      'valid',ai_teaching_regression_valid(own,r.simulation_id,p_candidate),'reviewed_at',r.reviewed_at);
  ELSIF p_action='review' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
    IF length(btrim(coalesce(p_expected,''))) NOT BETWEEN 2 AND 160
      OR NOT ai_teaching_regression_valid(own,p_simulation,p_candidate)
      THEN RAISE EXCEPTION 'Prueba vencida o expectativa inválida'; END IF;
    SELECT * INTO s FROM ai_teaching_simulations WHERE owner_uid=own AND id=p_simulation;
    IF jsonb_typeof(s.result->'candidate') IS DISTINCT FROM 'array' OR NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(s.result->'candidate') x
      WHERE strpos(lower(coalesce(x->>'answer','')),lower(btrim(p_expected)))>0)
      THEN RAISE EXCEPTION 'La respuesta no contiene la expectativa indicada'; END IF;
    INSERT INTO ai_teaching_regressions(owner_uid,candidate_id,simulation_id,expected_phrase,reviewed_by)
      VALUES(own,p_candidate,p_simulation,btrim(p_expected),actor)
      ON CONFLICT(owner_uid,candidate_id) DO UPDATE SET simulation_id=EXCLUDED.simulation_id,
        expected_phrase=EXCLUDED.expected_phrase,reviewed_by=EXCLUDED.reviewed_by,reviewed_at=now();
    RETURN '{"ok":true}'::jsonb;
  END IF;
  RAISE EXCEPTION 'Acción inválida';
END $$;
REVOKE ALL ON FUNCTION ai_teaching_regression_manage(text,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_teaching_regression_manage(text,uuid,uuid,text) TO authenticated;

ALTER FUNCTION omni_training_manage(text,text,uuid) RENAME TO omni_training_manage_before_regressions;
REVOKE ALL ON FUNCTION omni_training_manage_before_regressions(text,text,uuid) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); t omni_agent_training_turns%ROWTYPE; sim uuid;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='approve' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
    SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Enseñanza inválida'; END IF;
    IF t.status='proposed' AND (t.replaces_id IS NOT NULL OR t.source_suggestion_id IS NOT NULL OR t.restored_from_id IS NOT NULL) THEN
      SELECT simulation_id INTO sim FROM ai_teaching_regressions WHERE owner_uid=own AND candidate_id=p_id;
      IF sim IS NULL OR NOT ai_teaching_regression_valid(own,sim,p_id) THEN
        RAISE EXCEPTION 'Probá y revisá la corrección con una expectativa antes de aprobar';
      END IF;
    END IF;
  END IF;
  RETURN omni_training_manage_before_regressions(p_action,p_text,p_id);
END $$;
REVOKE ALL ON FUNCTION omni_training_manage(text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION omni_training_manage(text,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
