-- Separate independent teaching proposals while retaining one conversation turn.
BEGIN;
ALTER TABLE omni_agent_training_turns ADD COLUMN parent_turn_id uuid;
ALTER TABLE omni_agent_training_turns ADD CONSTRAINT training_parent_owner
  FOREIGN KEY(owner_uid,parent_turn_id) REFERENCES omni_agent_training_turns(owner_uid,id)
  ON DELETE SET NULL (parent_turn_id);

ALTER FUNCTION omni_training_worker(text,uuid,uuid,uuid,text) RENAME TO omni_training_worker_before_multiple;
REVOKE ALL ON FUNCTION omni_training_worker_before_multiple(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION omni_training_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_text text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE response jsonb; proposals jsonb; result jsonb; t omni_agent_training_turns%ROWTYPE; item jsonb; n integer;
BEGIN
  IF p_action<>'complete' THEN
    result:=omni_training_worker_before_multiple(p_action,p_owner,p_worker,p_id,p_text);
    IF p_action='claim' AND result IS NOT NULL THEN RETURN result||'{"multiple_proposals":true}'::jsonb; END IF;
    RETURN result;
  END IF;
  BEGIN response:=p_text::jsonb; EXCEPTION WHEN others THEN response:='{}'; END;
  IF NOT (response ? 'proposals') THEN
    RETURN omni_training_worker_before_multiple(p_action,p_owner,p_worker,p_id,p_text);
  END IF;
  proposals:=response->'proposals';
  IF jsonb_typeof(proposals) IS DISTINCT FROM 'array' THEN
    RETURN omni_training_worker_before_multiple('fail',p_owner,p_worker,p_id,NULL);
  END IF;
  IF jsonb_array_length(proposals) NOT BETWEEN 2 AND 4
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(proposals) x WHERE jsonb_typeof(x)<>'string'
      OR length(btrim(x#>>'{}')) NOT BETWEEN 2 AND 1200)
    OR (SELECT count(DISTINCT btrim(x#>>'{}')) FROM jsonb_array_elements(proposals) x)<>jsonb_array_length(proposals)
    THEN RETURN omni_training_worker_before_multiple('fail',p_owner,p_worker,p_id,NULL); END IF;
  SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=p_owner AND id=p_id
    AND worker_id=p_worker AND status='processing' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- A correction of a particular rule must preserve its replacement identity.
  IF t.replaces_id IS NOT NULL OR t.source_suggestion_id IS NOT NULL THEN
    RETURN omni_training_worker_before_multiple('fail',p_owner,p_worker,p_id,NULL);
  END IF;
  result:=omni_training_worker_before_multiple('complete',p_owner,p_worker,p_id,
    jsonb_build_object('reply',response->>'reply','proposal',proposals->>0)::text);
  IF result IS NULL OR NOT EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=p_owner
    AND id=p_id AND status='proposed') THEN RETURN result; END IF;
  FOR item,n IN SELECT value,ordinality::integer FROM jsonb_array_elements(proposals) WITH ORDINALITY LOOP
    IF n>1 THEN
      INSERT INTO omni_agent_training_turns(owner_uid,instruction,proposal,reply,status,parent_turn_id,created_at)
        VALUES(p_owner,t.instruction,btrim(item#>>'{}'),'Propuesta independiente para revisar.','proposed',p_id,clock_timestamp());
    END IF;
  END LOOP;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION omni_training_worker(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION omni_training_worker(text,uuid,uuid,uuid,text) TO service_role;

ALTER FUNCTION omni_training_manage(text,text,uuid) RENAME TO omni_training_manage_before_multiple;
REVOKE ALL ON FUNCTION omni_training_manage_before_multiple(text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); rows jsonb; result jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  rows:=omni_training_manage_before_multiple(p_action,p_text,p_id);
  SELECT coalesce(jsonb_agg(x||jsonb_build_object('parent_turn_id',t.parent_turn_id) ORDER BY n),'[]')
    INTO result FROM jsonb_array_elements(rows) WITH ORDINALITY a(x,n)
    JOIN omni_agent_training_turns t ON t.owner_uid=own AND t.id=(x->>'id')::uuid;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION omni_training_manage(text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION omni_training_manage(text,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
