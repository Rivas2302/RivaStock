-- Stage attention Skill and response model changes without modifying live configuration.
BEGIN;
CREATE TABLE ai_change_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('skill','model')),
  payload jsonb NOT NULL,
  baseline jsonb NOT NULL,
  simulation_id uuid,
  expected_phrase text,
  reviewed_by uuid REFERENCES auth.users(id),
  status text NOT NULL DEFAULT 'testing' CHECK(status IN ('testing','reviewed','applied','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_uid,id),
  FOREIGN KEY(owner_uid,simulation_id) REFERENCES ai_teaching_simulations(owner_uid,id)
);
CREATE TABLE ai_change_checks (
  owner_uid uuid NOT NULL, change_id uuid NOT NULL, prior_candidate_id uuid NOT NULL,
  questions jsonb NOT NULL, expected_phrase text NOT NULL, simulation_id uuid,
  PRIMARY KEY(owner_uid,change_id,prior_candidate_id),
  FOREIGN KEY(owner_uid,change_id) REFERENCES ai_change_proposals(owner_uid,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_uid,simulation_id) REFERENCES ai_teaching_simulations(owner_uid,id)
);
ALTER TABLE ai_change_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_change_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_change_proposals,ai_change_checks FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_change_proposals,ai_change_checks TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_change_proposals
 FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_change_checks
 FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');
ALTER TABLE ai_teaching_simulations ADD COLUMN change_id uuid;
ALTER TABLE ai_teaching_simulations ADD COLUMN candidate_model text;
ALTER TABLE ai_teaching_simulations ADD COLUMN candidate_skills_by_turn jsonb;
ALTER TABLE ai_teaching_simulations ADD CONSTRAINT ai_simulation_change_fk
 FOREIGN KEY(owner_uid,change_id) REFERENCES ai_change_proposals(owner_uid,id);

CREATE FUNCTION ai_change_baseline(p_owner uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object(
 'generator_contract','attention-v1',
 'model',coalesce((SELECT agent_text_model FROM omni_settings WHERE owner_uid=p_owner),'codex-luna'),
 'teachings',coalesce((SELECT jsonb_agg(jsonb_build_array(a.teaching_id,a.version_id) ORDER BY a.teaching_id)
   FROM ai_teaching_assignments a WHERE a.owner_uid=p_owner AND a.destination='atencion'),'[]'),
 'skills',coalesce((SELECT jsonb_agg(jsonb_build_array(b.document_id,b.version_id,b.revision,
     d.status,d.rag_enabled,d.index_status,d.published_version_id,d.indexed_version_id,
     g.version_id IS NOT NULL) ORDER BY b.document_id,b.version_id)
   FROM ai_skill_bindings b LEFT JOIN knowledge_documents d ON (d.user_id,d.id)=(b.owner_uid,b.document_id)
   LEFT JOIN ai_document_source_grants g ON (g.owner_uid,g.document_id,g.version_id,g.destination)=
     (b.owner_uid,b.document_id,b.version_id,b.destination)
   WHERE b.owner_uid=p_owner AND b.destination='atencion'),'[]'),
 'regressions',coalesce((SELECT jsonb_agg(jsonb_build_array(r.candidate_id,r.simulation_id,r.expected_phrase)
   ORDER BY r.candidate_id) FROM ai_teaching_regressions r JOIN omni_agent_training_turns t
   ON (t.owner_uid,t.id)=(r.owner_uid,r.candidate_id) WHERE r.owner_uid=p_owner AND t.status='approved'),'[]'))
$$;

-- Match the live selector's lexical ranking, using the proposed binding in memory.
CREATE FUNCTION ai_change_skills(p_owner uuid,p_payload jsonb,p_question text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH bindings AS (
   SELECT b.document_id,b.version_id,b.revision,d.title,b.description,b.conditions,
     coalesce(nullif(v.content_markdown,''),v.extracted_text) steps
   FROM ai_skill_bindings b JOIN knowledge_documents d ON (d.user_id,d.id)=(b.owner_uid,b.document_id)
   JOIN knowledge_document_versions v ON (v.user_id,v.document_id,v.id)=(b.owner_uid,b.document_id,b.version_id)
   JOIN ai_document_source_grants g ON (g.owner_uid,g.document_id,g.version_id,g.destination)=
     (b.owner_uid,b.document_id,b.version_id,b.destination)
   WHERE b.owner_uid=p_owner AND b.destination='atencion' AND d.status='published' AND d.rag_enabled
     AND d.index_status='ready' AND d.published_version_id=b.version_id AND d.indexed_version_id=b.version_id
     AND length(btrim(coalesce(nullif(v.content_markdown,''),v.extracted_text,''))) BETWEEN 2 AND 12000
     AND NOT (b.document_id=(p_payload->>'document_id')::uuid AND b.version_id=(p_payload->>'version_id')::uuid)
   UNION ALL
   SELECT d.id,v.id,coalesce((p_payload->>'revision')::uuid,gen_random_uuid()),d.title,
     p_payload->>'description',ARRAY(SELECT jsonb_array_elements_text(p_payload->'conditions')),
     coalesce(nullif(v.content_markdown,''),v.extracted_text)
   FROM knowledge_documents d JOIN knowledge_document_versions v ON (v.user_id,v.document_id)=(d.user_id,d.id)
   JOIN ai_document_source_grants g ON (g.owner_uid,g.document_id,g.version_id)=(d.user_id,d.id,v.id)
   WHERE p_payload->>'operation'='save' AND d.user_id=p_owner AND d.id=(p_payload->>'document_id')::uuid
     AND v.id=(p_payload->>'version_id')::uuid AND g.destination='atencion' AND d.status='published'
     AND d.rag_enabled AND d.index_status='ready' AND d.published_version_id=v.id AND d.indexed_version_id=v.id
 ), selected AS (
   SELECT * FROM bindings b WHERE EXISTS(SELECT 1 FROM unnest(b.conditions) phrase
     WHERE omni_agent_normalize(phrase)<>'' AND position(' '||omni_agent_normalize(phrase)||' '
       in ' '||omni_agent_normalize(left(coalesce(p_question,''),1500))||' ')>0)
   ORDER BY document_id LIMIT 3
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('document_id',document_id,'version_id',version_id,'revision',revision,
   'title',title,'description',description,'steps',steps) ORDER BY document_id),'[]') FROM selected
$$;

CREATE FUNCTION ai_change_prepare_sim(p_owner uuid,p_change uuid,p_sim uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c ai_change_proposals%ROWTYPE; s ai_teaching_simulations%ROWTYPE; selected jsonb;
BEGIN
 SELECT * INTO STRICT c FROM ai_change_proposals WHERE owner_uid=p_owner AND id=p_change;
 SELECT * INTO STRICT s FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=p_sim;
 IF c.kind='skill' THEN
   SELECT coalesce(jsonb_agg(ai_change_skills(p_owner,c.payload,q#>>'{}') ORDER BY n),'[]')
   INTO selected FROM jsonb_array_elements(s.questions) WITH ORDINALITY x(q,n);
 ELSE selected:=s.skill_snapshot; END IF;
 UPDATE ai_teaching_simulations SET change_id=p_change,candidate_skills_by_turn=selected,
   candidate_model=CASE WHEN c.kind='model' THEN c.payload->>'model' ELSE s.model END
   WHERE owner_uid=p_owner AND id=p_sim;
END $$;

CREATE FUNCTION ai_change_result_passed(p_owner uuid,p_sim uuid,p_change uuid,p_phrase text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM ai_teaching_simulations s WHERE s.owner_uid=p_owner AND s.id=p_sim
   AND s.change_id=p_change AND s.status='completed' AND s.result->>'change_protocol'='1'
   AND jsonb_typeof(s.result->'candidate')='array'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.result->'candidate')='array'
     THEN s.result->'candidate' ELSE '[]'::jsonb END) t
     WHERE strpos(lower(coalesce(t->>'answer','')),lower(p_phrase))>0))
$$;

ALTER FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_worker_before_changes;
REVOKE ALL ON FUNCTION ai_teaching_simulation_worker_before_changes(text,uuid,uuid,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION ai_teaching_simulation_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,
 p_result jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE job record; c ai_change_proposals%ROWTYPE; base ai_teaching_simulations%ROWTYPE; new_id uuid;
 claimed jsonb; s ai_teaching_simulations%ROWTYPE;
BEGIN
 -- Older Bridges must not consume staged jobs they cannot evaluate.
 IF p_action='claim' AND coalesce(p_result->>'change_protocol','')<>'1' AND EXISTS(
   SELECT 1 FROM ai_teaching_simulations WHERE owner_uid=p_owner AND change_id IS NOT NULL
     AND (status='queued' OR (status='processing' AND lease_until<now()))) THEN RETURN NULL; END IF;
 IF p_action='claim' AND coalesce(p_result->>'change_protocol','')='1' AND EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL) THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,885));
   IF (SELECT count(*) FROM ai_teaching_simulations WHERE owner_uid=p_owner AND status IN ('queued','processing'))<3
     AND (SELECT count(*) FROM ai_teaching_simulations WHERE owner_uid=p_owner AND change_id IS NOT NULL
       AND created_at>now()-interval '24 hours')<40 THEN
     SELECT k.*,p.baseline,p.simulation_id AS base_id INTO job FROM ai_change_checks k
       JOIN ai_change_proposals p ON (p.owner_uid,p.id)=(k.owner_uid,k.change_id)
       WHERE k.owner_uid=p_owner AND k.simulation_id IS NULL AND p.status='reviewed'
       AND p.baseline=ai_change_baseline(p_owner)
       ORDER BY p.created_at,k.prior_candidate_id LIMIT 1 FOR UPDATE OF k SKIP LOCKED;
     IF FOUND THEN
       SELECT * INTO STRICT base FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=job.base_id;
       INSERT INTO ai_teaching_simulations(owner_uid,questions,current_rules,candidate_rules,source_versions,model,regression_replay)
         VALUES(p_owner,job.questions,base.current_rules,base.candidate_rules,base.source_versions,base.model,true)
         RETURNING id INTO new_id;
       PERFORM ai_change_prepare_sim(p_owner,job.change_id,new_id);
       UPDATE ai_change_checks SET simulation_id=new_id WHERE owner_uid=p_owner AND change_id=job.change_id
         AND prior_candidate_id=job.prior_candidate_id;
     END IF;
   END IF;
 END IF;
 claimed:=ai_teaching_simulation_worker_before_changes(p_action,p_owner,p_worker,p_id,p_result);
 IF p_action='claim' AND claimed IS NOT NULL THEN
   SELECT * INTO s FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=(claimed->>'id')::uuid;
   IF s.change_id IS NOT NULL THEN
     RETURN claimed||jsonb_build_object('change_protocol',1,'candidate_model',s.candidate_model,
       'candidate_skills_by_turn',s.candidate_skills_by_turn);
   END IF;
 END IF;
 RETURN claimed;
END $$;
REVOKE ALL ON FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) TO service_role;

CREATE FUNCTION ai_change_validate(p_owner uuid,p_kind text,p_payload jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE doc uuid; ver uuid; rev uuid; actual uuid; op text;
BEGIN
 IF p_kind='model' THEN
   IF coalesce(p_payload->>'model','') NOT IN ('qwen-0.6b','qwen-1.7b','codex-luna','codex-sol','codex-astra')
     THEN RAISE EXCEPTION 'Modelo inválido'; END IF;
 ELSIF p_kind='skill' THEN
   BEGIN doc:=(p_payload->>'document_id')::uuid; ver:=(p_payload->>'version_id')::uuid;
     rev:=(p_payload->>'previous_revision')::uuid;
   EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Skill inválida'; END;
   op:=p_payload->>'operation';
   IF doc IS NULL OR ver IS NULL OR op IS NULL OR op NOT IN ('save','remove') THEN RAISE EXCEPTION 'Skill inválida'; END IF;
   SELECT revision INTO actual FROM ai_skill_bindings WHERE owner_uid=p_owner AND document_id=doc
     AND version_id=ver AND destination='atencion';
   IF actual IS DISTINCT FROM rev OR (op='remove' AND actual IS NULL) THEN RAISE EXCEPTION 'La Skill cambió'; END IF;
   IF op='save' THEN
     IF length(btrim(coalesce(p_payload->>'description',''))) NOT BETWEEN 2 AND 500
       OR jsonb_typeof(p_payload->'conditions') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Skill inválida'; END IF;
     IF jsonb_array_length(p_payload->'conditions') NOT BETWEEN 1 AND 12 OR EXISTS(
       SELECT 1 FROM jsonb_array_elements(p_payload->'conditions') x WHERE jsonb_typeof(x)<>'string'
         OR length(btrim(x#>>'{}')) NOT BETWEEN 2 AND 120) THEN RAISE EXCEPTION 'Condiciones inválidas'; END IF;
     IF NOT EXISTS(SELECT 1 FROM knowledge_documents d JOIN knowledge_document_versions v
       ON (v.user_id,v.document_id,v.id)=(d.user_id,d.id,ver)
       JOIN ai_document_source_grants g ON (g.owner_uid,g.document_id,g.version_id,g.destination)=
         (d.user_id,d.id,v.id,'atencion')
       WHERE d.user_id=p_owner AND d.id=doc AND d.status='published' AND d.rag_enabled AND d.index_status='ready'
         AND d.published_version_id=ver AND d.indexed_version_id=ver
         AND length(btrim(coalesce(nullif(v.content_markdown,''),v.extracted_text,''))) BETWEEN 2 AND 12000)
       THEN RAISE EXCEPTION 'Versión no autorizada'; END IF;
   END IF;
 ELSE RAISE EXCEPTION 'Cambio inválido'; END IF;
END $$;

CREATE FUNCTION ai_change_manage(p_action text,p_id uuid DEFAULT NULL,p_kind text DEFAULT NULL,
 p_payload jsonb DEFAULT NULL,p_questions jsonb DEFAULT NULL,p_expected text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); c ai_change_proposals%ROWTYPE; sim jsonb; sid uuid; p jsonb;
 checks jsonb; loop_check record; result jsonb;
BEGIN
 IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
 IF p_action='create' THEN
   IF p_kind IS NULL OR p_kind NOT IN ('skill','model') OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
     OR octet_length(p_payload::text)>8000
     THEN RAISE EXCEPTION 'Cambio inválido'; END IF;
   p:=p_payload;
   PERFORM ai_change_validate(own,p_kind,p);
   IF p_kind='model' AND p->>'model'=ai_change_baseline(own)->>'model' THEN RAISE EXCEPTION 'El modelo ya está activo'; END IF;
   IF p_kind='skill' THEN p:=p||jsonb_build_object('revision',gen_random_uuid()); END IF;
   sim:=ai_teaching_simulation_manage('create',NULL,NULL,p_questions);
   sid:=(sim->>'id')::uuid;
   INSERT INTO ai_change_proposals(owner_uid,kind,payload,baseline,simulation_id)
     VALUES(own,p_kind,p,ai_change_baseline(own),sid) RETURNING * INTO c;
   PERFORM ai_change_prepare_sim(own,c.id,sid);
 ELSIF p_action IN ('get','review','apply','cancel','retry') THEN
   SELECT * INTO c FROM ai_change_proposals WHERE owner_uid=own AND id=p_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Cambio inválido'; END IF;
   IF p_action='cancel' THEN
     IF c.status IN ('testing','reviewed') THEN
       UPDATE ai_teaching_simulations SET status='cancelled',worker_id=NULL,lease_until=NULL,updated_at=now()
       WHERE owner_uid=own AND change_id=c.id AND status IN ('queued','processing');
       UPDATE ai_change_proposals SET status='cancelled' WHERE id=c.id RETURNING * INTO c;
     END IF;
   ELSIF p_action IN ('review','apply','retry') THEN
     IF c.status NOT IN ('testing','reviewed') OR c.baseline IS DISTINCT FROM ai_change_baseline(own)
       THEN RAISE EXCEPTION 'La configuración cambió. Iniciá otra prueba.'; END IF;
     PERFORM ai_change_validate(own,c.kind,c.payload);
     IF p_action='review' THEN
       IF c.kind='skill' AND NOT EXISTS(SELECT 1 FROM ai_teaching_simulations s
         WHERE s.owner_uid=own AND s.id=c.simulation_id
           AND s.candidate_skills_by_turn IS DISTINCT FROM s.skill_snapshot)
         THEN RAISE EXCEPTION 'Ningún mensaje activó el cambio de Skill. Probá otra pregunta.'; END IF;
       IF length(btrim(coalesce(p_expected,''))) NOT BETWEEN 2 AND 160
         OR NOT ai_change_result_passed(own,c.simulation_id,c.id,btrim(p_expected))
         THEN RAISE EXCEPTION 'La prueba no contiene la expectativa o no está completa'; END IF;
       UPDATE ai_change_proposals SET status='reviewed',expected_phrase=btrim(p_expected),reviewed_by=auth.uid()
         WHERE id=c.id RETURNING * INTO c;
       INSERT INTO ai_change_checks(owner_uid,change_id,prior_candidate_id,questions,expected_phrase)
         SELECT own,c.id,r.candidate_id,s.questions,r.expected_phrase FROM ai_teaching_regressions r
         JOIN ai_teaching_simulations s ON (s.owner_uid,s.id)=(r.owner_uid,r.simulation_id)
         JOIN omni_agent_training_turns t ON (t.owner_uid,t.id)=(r.owner_uid,r.candidate_id)
         WHERE r.owner_uid=own AND t.status='approved'
         ON CONFLICT(owner_uid,change_id,prior_candidate_id) DO NOTHING;
     ELSIF p_action='retry' THEN
       IF c.status<>'reviewed' THEN RAISE EXCEPTION 'Revisá primero la prueba'; END IF;
       FOR loop_check IN SELECT * FROM ai_change_checks WHERE owner_uid=own AND change_id=c.id AND simulation_id IS NOT NULL
         AND NOT ai_change_result_passed(own,simulation_id,c.id,expected_phrase)
       LOOP
         IF EXISTS(SELECT 1 FROM ai_teaching_simulations WHERE owner_uid=own AND id=loop_check.simulation_id AND status IN ('queued','processing'))
           THEN CONTINUE; END IF;
         UPDATE ai_change_checks SET simulation_id=NULL WHERE owner_uid=own AND change_id=c.id
           AND prior_candidate_id=loop_check.prior_candidate_id;
       END LOOP;
     ELSE
       IF c.status<>'reviewed' OR NOT ai_change_result_passed(own,c.simulation_id,c.id,c.expected_phrase)
         OR EXISTS(SELECT 1 FROM ai_change_checks k WHERE k.owner_uid=own AND k.change_id=c.id
           AND (k.simulation_id IS NULL OR NOT ai_change_result_passed(own,k.simulation_id,c.id,k.expected_phrase)))
         THEN RAISE EXCEPTION 'Hay pruebas pendientes o fallidas'; END IF;
       PERFORM set_config('app.ai_change_apply',c.id::text,true);
       IF c.kind='model' THEN
         UPDATE omni_settings SET agent_text_model=c.payload->>'model' WHERE owner_uid=own;
         IF NOT FOUND THEN RAISE EXCEPTION 'Configuración inexistente'; END IF;
         INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,auth.uid(),'agent_model_reviewed',c.id::text);
       ELSE
         PERFORM ai_skill_manage_before_changes(c.payload->>'operation',(c.payload->>'document_id')::uuid,
           (c.payload->>'version_id')::uuid,'atencion',c.payload->>'description',
           ARRAY(SELECT jsonb_array_elements_text(c.payload->'conditions')),(c.payload->>'previous_revision')::uuid);
       END IF;
       UPDATE ai_change_proposals SET status='applied' WHERE id=c.id RETURNING * INTO c;
     END IF;
   END IF;
 ELSE RAISE EXCEPTION 'Acción inválida'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('candidate_id',k.prior_candidate_id,'simulation_id',k.simulation_id,
   'status',CASE WHEN k.simulation_id IS NULL THEN 'queued' WHEN s.status='completed' THEN
     CASE WHEN ai_change_result_passed(own,s.id,c.id,k.expected_phrase) THEN 'passed' ELSE 'failed' END ELSE s.status END)
   ORDER BY k.prior_candidate_id),'[]') INTO checks FROM ai_change_checks k LEFT JOIN ai_teaching_simulations s
   ON (s.owner_uid,s.id)=(k.owner_uid,k.simulation_id) WHERE k.owner_uid=own AND k.change_id=c.id;
 SELECT jsonb_build_object('id',c.id,'kind',c.kind,'status',c.status,'simulation_id',c.simulation_id,
   'expected',c.expected_phrase,'checks',checks,'stale',c.baseline IS DISTINCT FROM ai_change_baseline(own)) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_change_manage(text,uuid,text,jsonb,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_change_manage(text,uuid,text,jsonb,jsonb,text) TO authenticated;

ALTER FUNCTION ai_skill_manage(text,uuid,uuid,text,text,text[],uuid) RENAME TO ai_skill_manage_before_changes;
REVOKE ALL ON FUNCTION ai_skill_manage_before_changes(text,uuid,uuid,text,text,text[],uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION ai_skill_manage(p_action text,p_document uuid,p_version uuid DEFAULT NULL,p_destination text DEFAULT NULL,
 p_description text DEFAULT NULL,p_conditions text[] DEFAULT NULL,p_revision uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_action IN ('save','remove') AND p_destination='atencion' AND EXISTS(
   SELECT 1 FROM ai_unified_attention WHERE owner_uid=omni_owner_for('admin') AND enabled)
   THEN RAISE EXCEPTION 'Probá y aprobá el cambio de Skill antes de activarlo'; END IF;
 RETURN ai_skill_manage_before_changes(p_action,p_document,p_version,p_destination,p_description,p_conditions,p_revision);
END $$;
REVOKE ALL ON FUNCTION ai_skill_manage(text,uuid,uuid,text,text,text[],uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_skill_manage(text,uuid,uuid,text,text,text[],uuid) TO authenticated;

ALTER FUNCTION omni_agent_settings(jsonb) RENAME TO omni_agent_settings_before_changes;
REVOKE ALL ON FUNCTION omni_agent_settings_before_changes(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION omni_agent_settings(p_config jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin');
BEGIN
 IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
 IF p_config ? 'textModel' AND p_config->>'textModel' IS DISTINCT FROM ai_change_baseline(own)->>'model'
   AND EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=own AND enabled)
   THEN RAISE EXCEPTION 'Probá y aprobá el cambio de modelo antes de activarlo'; END IF;
 RETURN omni_agent_settings_before_changes(p_config);
END $$;
REVOKE ALL ON FUNCTION omni_agent_settings(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION omni_agent_settings(jsonb) TO authenticated;
REVOKE ALL ON FUNCTION ai_change_baseline(uuid),ai_change_skills(uuid,jsonb,text),ai_change_prepare_sim(uuid,uuid,uuid),
 ai_change_result_passed(uuid,uuid,uuid,text),ai_change_validate(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
