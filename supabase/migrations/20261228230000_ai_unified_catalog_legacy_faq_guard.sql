BEGIN;

-- The unified attention path may only use reviewed teachings and explicitly
-- granted documents. The legacy stock helper also answers exact legacy FAQs.
ALTER FUNCTION public.ai_omni_stock_page(uuid,text,uuid)
  RENAME TO ai_omni_stock_page_before_faq_guard;
REVOKE ALL ON FUNCTION public.ai_omni_stock_page_before_faq_guard(uuid,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.ai_omni_stock_page(p_owner uuid,p_question text,p_conversation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM omni_settings s
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.agent_faq,'[]'::jsonb)) f
    WHERE s.owner_uid=p_owner
      AND omni_agent_normalize(f->>'question')=omni_agent_normalize(left(p_question,1500))
  ) THEN
    -- Let the unified knowledge and teaching selectors handle the question.
    RETURN NULL;
  END IF;
  RETURN ai_omni_stock_page_before_faq_guard(p_owner,p_question,p_conversation);
END $$;

REVOKE ALL ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
