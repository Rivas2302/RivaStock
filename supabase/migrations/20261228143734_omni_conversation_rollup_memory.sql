-- Compact, tenant-scoped conversation context for the omnichannel agent.
BEGIN;

CREATE TABLE IF NOT EXISTS public.omni_conversation_memory (
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 3000),
  summarized_message_count integer NOT NULL CHECK (summarized_message_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_uid, conversation_id),
  FOREIGN KEY (owner_uid, conversation_id)
    REFERENCES public.omni_conversations(owner_uid, id) ON DELETE CASCADE
);
ALTER TABLE public.omni_conversation_memory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_conversation_memory FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.omni_conversation_memory TO service_role;

CREATE OR REPLACE FUNCTION public.omni_agent_conversation_memory(
  p_action text, p_owner uuid, p_worker uuid, p_suggestion uuid, p_payload jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s omni_suggestions%ROWTYPE;
  c omni_conversations%ROWTYPE;
  v_summary text;
  v_total integer;
  v_through integer;
  v_rows integer;
  v_auto boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('read','write') OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Invalid action';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Invalid worker';
  END IF;
  SELECT * INTO s FROM omni_suggestions WHERE id=p_suggestion AND owner_uid=p_owner;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM omni_conversations WHERE id=s.conversation_id AND owner_uid=p_owner;
  IF NOT FOUND OR c.control <> 'suggest' OR c.version <> s.version THEN RETURN NULL; END IF;

  SELECT count(*)::integer INTO v_total FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=c.id AND m.status <> 'deleted'
      AND m.direction IN ('incoming','outgoing') AND nullif(btrim(m.body),'') IS NOT NULL;
  SELECT coalesce(auto_reply_enabled,false) INTO v_auto FROM omni_settings WHERE owner_uid=p_owner;

  IF p_action='read' THEN
    SELECT summary, summarized_message_count INTO v_summary, v_through
      FROM omni_conversation_memory WHERE owner_uid=p_owner AND conversation_id=c.id;
    RETURN jsonb_build_object('summary',coalesce(v_summary,''),'summarizedMessageCount',coalesce(v_through,0),
      'totalMessageCount',v_total,'autoReplyEnabled',coalesce(v_auto,false));
  END IF;

  IF NOT coalesce(v_auto,false)
    OR NOT EXISTS (SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.conversation_id=c.id
      AND o.auto_suggestion_id=p_suggestion AND o.status='accepted')
    OR jsonb_typeof(p_payload->'summary') IS DISTINCT FROM 'string'
    OR length(btrim(coalesce(p_payload->>'summary',''))) NOT BETWEEN 1 AND 3000
    OR jsonb_typeof(p_payload->'throughCount') IS DISTINCT FROM 'number'
    OR coalesce(p_payload->>'throughCount','') !~ '^[0-9]{1,9}$' THEN
    RETURN jsonb_build_object('ok',false);
  END IF;
  v_summary:=btrim(p_payload->>'summary');
  v_through:=least((p_payload->>'throughCount')::integer,v_total);
  IF v_through < 24 THEN RETURN jsonb_build_object('ok',false); END IF;

  INSERT INTO omni_conversation_memory(owner_uid,conversation_id,summary,summarized_message_count)
    VALUES(p_owner,c.id,v_summary,v_through)
  ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET
    summary=excluded.summary,
    summarized_message_count=excluded.summarized_message_count,
    updated_at=now()
  WHERE omni_conversation_memory.summarized_message_count < excluded.summarized_message_count;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN jsonb_build_object('ok',true,'stored',v_rows=1);
END;
$$;
REVOKE ALL ON FUNCTION public.omni_agent_conversation_memory(text,uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_agent_conversation_memory(text,uuid,uuid,uuid,jsonb) TO service_role;

COMMIT;
