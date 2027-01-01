BEGIN;
-- Record bounded failure categories only after validating the worker lease.
CREATE FUNCTION public.ai_teaching_simulation_fail_diagnostic(p_owner uuid,p_worker uuid,p_id uuid,p_stage text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF p_stage IS NULL OR p_stage NOT IN ('context_failed','provider_failed','response_unverified','save_failed','cancelled','unknown')
    THEN RAISE EXCEPTION 'Etapa inválida'; END IF;
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  PERFORM 1 FROM ai_teaching_simulations WHERE owner_uid=p_owner AND id=p_id AND worker_id=p_worker
    AND status='processing' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  result:=ai_teaching_simulation_worker('fail',p_owner,p_worker,p_id,NULL);
  UPDATE ai_teaching_simulations SET error_code=p_stage WHERE owner_uid=p_owner AND id=p_id AND status='failed';
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_fail_diagnostic(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_simulation_fail_diagnostic(uuid,uuid,uuid,text) TO service_role;
COMMIT;
