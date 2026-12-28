-- Delegation is limited to a single text-only child turn. No child tools,
-- recursive calls, writes, external delivery or implicit cross-profile access.
BEGIN;
CREATE TABLE ai_agent_delegation_scopes (
  owner_uid uuid NOT NULL, caller_id uuid NOT NULL, target_id uuid NOT NULL,
  PRIMARY KEY(owner_uid,caller_id,target_id), CHECK(caller_id<>target_id),
  FOREIGN KEY(owner_uid,caller_id) REFERENCES ai_agent_profiles(owner_uid,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_uid,target_id) REFERENCES ai_agent_profiles(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE ai_agent_delegation_scopes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_agent_delegation_scopes FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_agent_delegation_scopes TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_agent_delegation_scopes
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');
INSERT INTO ai_agent_capabilities VALUES('agente_consultar','Consultar otro agente autorizado',NULL,'read');

CREATE FUNCTION ai_agent_delegation_manage(p_profile uuid DEFAULT NULL,p_revision integer DEFAULT NULL,p_targets uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); p ai_agent_profiles%ROWTYPE; result jsonb;
BEGIN
  IF own IS NULL OR auth.uid() IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'Módulo no disponible'; END IF;
  IF p_profile IS NOT NULL THEN
    IF p_targets IS NULL OR cardinality(p_targets)>4 OR array_position(p_targets,NULL) IS NOT NULL
      OR p_profile=ANY(p_targets) OR cardinality(p_targets)<>(SELECT count(DISTINCT x) FROM unnest(p_targets) x)
      THEN RAISE EXCEPTION 'Destinos inválidos'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,924));
    SELECT * INTO p FROM ai_agent_profiles WHERE owner_uid=own AND id=p_profile FOR UPDATE;
    IF NOT FOUND OR p.revision IS DISTINCT FROM p_revision OR p.status='archived' THEN RAISE EXCEPTION 'El agente cambió'; END IF;
    IF (SELECT count(*) FROM ai_agent_profiles WHERE owner_uid=own AND id=ANY(p_targets) AND status='active')
      <>cardinality(p_targets) THEN RAISE EXCEPTION 'Los destinos deben estar activos'; END IF;
    DELETE FROM ai_agent_delegation_scopes WHERE owner_uid=own AND caller_id=p_profile;
    INSERT INTO ai_agent_delegation_scopes SELECT own,p_profile,x FROM unnest(p_targets) x;
    UPDATE ai_agent_profiles SET tools=CASE WHEN cardinality(p_targets)>0
      THEN ARRAY(SELECT DISTINCT unnest(tools||ARRAY['agente_consultar']))
      ELSE array_remove(tools,'agente_consultar') END,
      status=CASE WHEN status='active' THEN 'paused' ELSE status END,revision=revision+1,updated_at=now()
      WHERE owner_uid=own AND id=p_profile;
    DELETE FROM ai_agent_job_snapshots WHERE owner_uid=own AND profile_id=p_profile;
  ELSIF p_revision IS NOT NULL OR p_targets IS NOT NULL THEN RAISE EXCEPTION 'Solicitud inválida'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('caller_id',caller_id,'target_id',target_id)),'[]')
    INTO result FROM ai_agent_delegation_scopes WHERE owner_uid=own;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_agent_delegation_manage(uuid,integer,uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_agent_delegation_manage(uuid,integer,uuid[]) TO authenticated;

CREATE FUNCTION ai_agent_delegate_list(p_owner uuid,p_worker uuid,p_job uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; result jsonb;
BEGIN
  agent:=ai_agent_job_guard('tool',p_owner,p_worker,p_job,'agente_consultar');
  IF coalesce((agent->>'restricted')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'Agente inválido'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name) ORDER BY p.name),'[]')
    INTO result FROM ai_agent_delegation_scopes s JOIN ai_agent_profiles p
      ON p.owner_uid=s.owner_uid AND p.id=s.target_id
    WHERE s.owner_uid=p_owner AND s.caller_id=(agent->>'id')::uuid AND p.status='active';
  RETURN result;
END $$;
CREATE FUNCTION ai_agent_delegate_context(p_owner uuid,p_worker uuid,p_job uuid,p_target uuid,p_stamp text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; target ai_agent_profiles%ROWTYPE; rules jsonb; stamp text;
BEGIN
  agent:=ai_agent_job_guard('tool',p_owner,p_worker,p_job,'agente_consultar');
  IF coalesce((agent->>'restricted')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'Agente inválido'; END IF;
  SELECT p.* INTO target FROM ai_agent_delegation_scopes s JOIN ai_agent_profiles p
    ON p.owner_uid=s.owner_uid AND p.id=s.target_id
    WHERE s.owner_uid=p_owner AND s.caller_id=(agent->>'id')::uuid AND s.target_id=p_target AND p.status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Destino no autorizado'; END IF;
  SELECT coalesce(jsonb_agg(v ORDER BY v),'[]') INTO rules FROM (
    SELECT DISTINCT c.value AS v FROM jsonb_array_elements(agent->'rules') c
    JOIN jsonb_array_elements(ai_teaching_rules(p_owner,target.destination)) t ON t.value=c.value
  ) shared;
  stamp:=md5((jsonb_build_array(agent->'id',agent->'revision',target.id,target.revision,rules))::text);
  IF p_stamp IS NOT NULL AND p_stamp IS DISTINCT FROM stamp THEN RAISE EXCEPTION 'El agente cambió'; END IF;
  RETURN jsonb_build_object('id',target.id,'name',target.name,'goal',target.goal,
    'model',target.model,'effort',target.effort,'rules',rules,'stamp',stamp);
END $$;
REVOKE ALL ON FUNCTION ai_agent_delegate_list(uuid,uuid,uuid),ai_agent_delegate_context(uuid,uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_agent_delegate_list(uuid,uuid,uuid),ai_agent_delegate_context(uuid,uuid,uuid,uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
