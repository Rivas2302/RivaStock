BEGIN;

-- The simulation table also has a result column. Qualify it and use a
-- distinct local name so claiming a job cannot raise SQLSTATE 42702.
CREATE OR REPLACE FUNCTION public.ai_teaching_simulation_worker_before_replay(
  p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_result jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_result jsonb; v_skills jsonb;
BEGIN
  v_result:=ai_teaching_simulation_worker_before_skills(p_action,p_owner,p_worker,p_id,p_result);
  IF p_action='claim' AND v_result IS NOT NULL THEN
    SELECT s.skill_snapshot INTO v_skills FROM ai_teaching_simulations s
      WHERE s.owner_uid=p_owner AND s.id=(v_result->>'id')::uuid AND s.worker_id=p_worker;
    RETURN v_result||jsonb_build_object('skills_by_turn',coalesce(v_skills,'[]'));
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_worker_before_replay(text,uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
