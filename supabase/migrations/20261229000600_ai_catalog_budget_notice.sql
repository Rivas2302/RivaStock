BEGIN;

-- The legacy search notice can contain the unfiltered list. For an explicit
-- budget the context's product array is authoritative after the price filter.
ALTER FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb)
  RENAME TO omni_suggestion_context_before_budget_notice;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_before_budget_notice(uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_result jsonb; v_question text;
BEGIN
  v_result:=omni_suggestion_context_before_budget_notice(p_owner,p_worker,p_id,p_payload);
  v_question:=coalesce(nullif(p_payload->>'original_question',''),p_payload->>'question','');
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'task_state')='object'
    AND lower(v_question) ~ '(hasta|presupuesto de|presupuesto|menos de|m[aá]ximo) *[$]? *[0-9]' THEN
    v_result:=jsonb_set(v_result,'{task_state}',(v_result->'task_state')-'search_notice',false);
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
