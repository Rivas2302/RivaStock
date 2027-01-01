-- Keep restricted provider sessions bound to the exact authorized policy.
BEGIN;
CREATE TABLE public.ai_agent_chat_sessions (
  owner_uid uuid NOT NULL,
  chat_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  revision integer NOT NULL,
  rules jsonb NOT NULL,
  session_id text NOT NULL CHECK (session_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$'),
  PRIMARY KEY (owner_uid, chat_id),
  FOREIGN KEY (owner_uid, chat_id) REFERENCES public.ai_chats(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY (owner_uid, profile_id) REFERENCES public.ai_agent_profiles(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE public.ai_agent_chat_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_agent_chat_sessions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_agent_chat_sessions TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_agent_chat_sessions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION public.ai_agent_session_get(p_owner uuid,p_worker uuid,p_job uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; result text;
BEGIN
  agent:=ai_agent_job_guard('context',p_owner,p_worker,p_job);
  IF (agent->>'restricted')::boolean IS NOT TRUE THEN RETURN NULL; END IF;
  SELECT s.session_id INTO result
  FROM ai_agent_chat_sessions s
  JOIN ai_jobs j ON j.id=p_job AND j.user_id=s.owner_uid AND j.chat_id=s.chat_id
  JOIN ai_chats c ON c.id=s.chat_id AND c.user_id=s.owner_uid
  JOIN ai_agent_job_snapshots snap ON snap.job_id=j.id AND snap.owner_uid=s.owner_uid
  WHERE s.owner_uid=p_owner AND s.profile_id=snap.profile_id AND s.revision=snap.revision
    AND s.rules=snap.rules AND c.provider_session_id=s.session_id;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_agent_session_get(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_agent_session_get(uuid,uuid,uuid) TO service_role;

-- Only recover turns produced with the same profile and policy snapshot.
CREATE FUNCTION public.ai_agent_session_history(p_owner uuid,p_worker uuid,p_job uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; result jsonb;
BEGIN
  agent:=ai_agent_job_guard('context',p_owner,p_worker,p_job);
  IF (agent->>'restricted')::boolean IS NOT TRUE THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('role',m.role,'content',left(m.content,1200))
    ORDER BY m.created_at,m.id),'[]'::jsonb) INTO result
  FROM (
    SELECT msg.id,msg.role,msg.content,msg.created_at
    FROM ai_chat_messages msg
    JOIN ai_jobs j ON j.id=msg.job_id AND j.user_id=msg.user_id AND j.status='completed'
    JOIN ai_agent_job_snapshots previous ON previous.job_id=j.id AND previous.owner_uid=p_owner
    JOIN ai_agent_job_snapshots current ON current.job_id=p_job AND current.owner_uid=p_owner
    WHERE msg.user_id=p_owner AND msg.chat_id=(SELECT chat_id FROM ai_jobs WHERE id=p_job AND user_id=p_owner)
      AND msg.job_id<>p_job AND previous.profile_id=current.profile_id
      AND previous.revision=current.revision AND previous.rules=current.rules
    ORDER BY msg.created_at DESC,msg.id DESC LIMIT 24
  ) m;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_agent_session_history(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_agent_session_history(uuid,uuid,uuid) TO service_role;

-- General chats may recover only their own turns, excluding any turn made
-- under a restricted agent policy.
CREATE FUNCTION public.ai_workspace_general_history(p_owner uuid,p_worker uuid,p_job uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; result jsonb;
BEGIN
  agent:=ai_agent_job_guard('context',p_owner,p_worker,p_job);
  IF (agent->>'restricted')::boolean IS TRUE THEN RAISE EXCEPTION 'Chat restringido'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('role',m.role,'content',left(m.content,1200))
    ORDER BY m.created_at,m.id),'[]'::jsonb) INTO result
  FROM (
    SELECT msg.id,msg.role,msg.content,msg.created_at FROM ai_chat_messages msg
    JOIN ai_jobs j ON j.id=msg.job_id AND j.user_id=msg.user_id AND j.status='completed'
    WHERE msg.user_id=p_owner AND msg.chat_id=(SELECT chat_id FROM ai_jobs WHERE id=p_job AND user_id=p_owner)
      AND msg.job_id<>p_job AND NOT EXISTS(SELECT 1 FROM ai_agent_job_snapshots s WHERE s.job_id=j.id)
    ORDER BY msg.created_at DESC,msg.id DESC LIMIT 24
  ) m;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_general_history(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_workspace_general_history(uuid,uuid,uuid) TO service_role;

CREATE FUNCTION public.ai_agent_session_finish(p_owner uuid,p_worker uuid,p_job uuid,p_output text,p_session text,p_actions uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; snap ai_agent_job_snapshots%ROWTYPE; chat uuid; result jsonb;
BEGIN
  agent:=ai_agent_job_guard('complete',p_owner,p_worker,p_job);
  IF (agent->>'restricted')::boolean IS NOT TRUE OR p_session IS NULL THEN
    RAISE EXCEPTION 'Sesión de agente inválida';
  END IF;
  SELECT * INTO STRICT snap FROM ai_agent_job_snapshots WHERE job_id=p_job AND owner_uid=p_owner;
  SELECT chat_id INTO STRICT chat FROM ai_jobs WHERE id=p_job AND user_id=p_owner;
  IF coalesce(cardinality(p_actions),0)>10 OR EXISTS (
    SELECT 1 FROM unnest(coalesce(p_actions,ARRAY[]::uuid[])) id
    LEFT JOIN ai_commercial_action_links l ON l.request_id=id AND l.owner_uid=p_owner
      AND l.profile_id=snap.profile_id AND l.profile_revision=snap.revision
    WHERE l.request_id IS NULL
  ) THEN RAISE EXCEPTION 'Propuesta fuera del alcance del agente'; END IF;
  result:=ai_bridge_finish_chat_job_with_actions(p_owner,p_worker,p_job,true,p_output,NULL,p_session,coalesce(p_actions,ARRAY[]::uuid[]));
  INSERT INTO ai_agent_chat_sessions(owner_uid,chat_id,profile_id,revision,rules,session_id)
    VALUES(p_owner,chat,snap.profile_id,snap.revision,snap.rules,p_session)
    ON CONFLICT(owner_uid,chat_id) DO UPDATE SET profile_id=excluded.profile_id,revision=excluded.revision,
      rules=excluded.rules,session_id=excluded.session_id;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_agent_session_finish(uuid,uuid,uuid,text,text,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_agent_session_finish(uuid,uuid,uuid,text,text,uuid[]) TO service_role;
COMMIT;
