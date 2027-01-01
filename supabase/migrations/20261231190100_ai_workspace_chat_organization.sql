BEGIN;
CREATE TABLE public.ai_chat_organization (
  owner_uid uuid NOT NULL,
  chat_id uuid NOT NULL,
  pinned boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  project text CHECK (project IS NULL OR length(btrim(project)) BETWEEN 1 AND 80),
  PRIMARY KEY(owner_uid,chat_id),
  FOREIGN KEY(owner_uid,chat_id) REFERENCES public.ai_chats(user_id,id) ON DELETE CASCADE
);
ALTER TABLE public.ai_chat_organization ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_chat_organization FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_chat_organization TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_chat_organization
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION public.ai_workspace_chat_list(p_search text DEFAULT '',p_agent uuid DEFAULT NULL,
  p_project text DEFAULT NULL,p_archived boolean DEFAULT false,p_offset integer DEFAULT 0,p_limit integer DEFAULT 40)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=auth.uid(); rows jsonb; more boolean;
BEGIN
  IF own IS NULL OR omni_owner_for('admin') IS DISTINCT FROM own
    OR NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_offset<0 OR p_offset>1000000 OR p_limit NOT BETWEEN 1 AND 50 OR length(coalesce(p_search,''))>200
    THEN RAISE EXCEPTION 'Consulta inválida'; END IF;
  WITH selected AS (
    SELECT c.id,c.provider,c.title,c.last_message_preview,c.model_id,c.reasoning_effort,c.created_at,
      c.updated_at,c.last_message_at,coalesce(o.pinned,false) pinned,coalesce(o.archived,false) archived,
      o.project,b.profile_id agent_id,a.name agent_name,
      EXISTS(SELECT 1 FROM ai_jobs j WHERE j.user_id=own AND j.chat_id=c.id AND j.status IN ('pending','processing')) has_pending_job
    FROM ai_chats c LEFT JOIN ai_chat_organization o ON o.owner_uid=own AND o.chat_id=c.id
      LEFT JOIN ai_chat_agent_bindings b ON b.owner_uid=own AND b.chat_id=c.id
      LEFT JOIN ai_agent_profiles a ON a.owner_uid=own AND a.id=b.profile_id
    WHERE c.user_id=own AND coalesce(o.archived,false)=p_archived
      AND (p_agent IS NULL OR b.profile_id=p_agent)
      AND (p_project IS NULL OR o.project=p_project)
      AND (coalesce(btrim(p_search),'')='' OR position(lower(btrim(p_search)) in
        lower(c.title||' '||coalesce(c.last_message_preview,'')))>0)
    ORDER BY coalesce(o.pinned,false) DESC,c.last_message_at DESC,c.id
    OFFSET p_offset LIMIT p_limit+1
  ), numbered AS (
    SELECT *,row_number() OVER(ORDER BY pinned DESC,last_message_at DESC,id) n FROM selected
  )
  SELECT coalesce(jsonb_agg(to_jsonb(numbered)-'n' ORDER BY n) FILTER(WHERE n<=p_limit),'[]'::jsonb),
    coalesce(bool_or(n>p_limit),false) INTO rows,more FROM numbered;
  RETURN jsonb_build_object('chats',rows,'has_more',more,'next_offset',p_offset+jsonb_array_length(rows),
    'projects',coalesce((SELECT jsonb_agg(project ORDER BY project) FROM
      (SELECT DISTINCT project FROM ai_chat_organization WHERE owner_uid=own AND project IS NOT NULL) p),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_chat_list(text,uuid,text,boolean,integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_workspace_chat_list(text,uuid,text,boolean,integer,integer) TO authenticated;

CREATE FUNCTION public.ai_workspace_chat_organize(p_chat uuid,p_pinned boolean,p_archived boolean,p_project text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=auth.uid();
BEGIN
  IF own IS NULL OR omni_owner_for('admin') IS DISTINCT FROM own OR NOT business_module_enabled(own,'ai')
    OR NOT EXISTS(SELECT 1 FROM ai_chats WHERE user_id=own AND id=p_chat) THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF p_project IS NOT NULL AND length(btrim(p_project)) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Proyecto inválido'; END IF;
  INSERT INTO ai_chat_organization(owner_uid,chat_id,pinned,archived,project)
    VALUES(own,p_chat,coalesce(p_pinned,false),coalesce(p_archived,false),nullif(btrim(p_project),''))
    ON CONFLICT(owner_uid,chat_id) DO UPDATE SET pinned=excluded.pinned,archived=excluded.archived,project=excluded.project;
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_chat_organize(uuid,boolean,boolean,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_workspace_chat_organize(uuid,boolean,boolean,text) TO authenticated;

-- Bind the profile in the same transaction that creates the first job.
CREATE FUNCTION public.ai_workspace_send_new(p_key uuid,p_input text,p_profile uuid,p_model text,p_effort text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=auth.uid(); profile ai_agent_profiles%ROWTYPE; result jsonb; chat uuid; existing uuid;
BEGIN
  IF own IS NULL OR omni_owner_for('admin') IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  SELECT * INTO profile FROM ai_agent_profiles WHERE owner_uid=own AND id=p_profile AND status='active' FOR SHARE;
  IF NOT FOUND OR profile.model<>p_model OR profile.effort<>p_effort THEN RAISE EXCEPTION 'El agente cambió'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(own::text));
  SELECT chat_id INTO existing FROM ai_jobs WHERE user_id=own AND idempotency_key=p_key;
  IF existing IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ai_chat_agent_bindings
    WHERE owner_uid=own AND chat_id=existing AND profile_id=p_profile) THEN RAISE EXCEPTION 'Solicitud incompatible'; END IF;
  result:=ai_send_chat_message(p_key,'codex',p_input,false,false,p_model,p_effort,NULL);
  chat:=(result->>'chat_id')::uuid;
  INSERT INTO ai_chat_agent_bindings(owner_uid,chat_id,profile_id) VALUES(own,chat,p_profile)
    ON CONFLICT(owner_uid,chat_id) DO NOTHING;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_send_new(uuid,text,uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_workspace_send_new(uuid,text,uuid,text,text) TO authenticated;
COMMIT;
