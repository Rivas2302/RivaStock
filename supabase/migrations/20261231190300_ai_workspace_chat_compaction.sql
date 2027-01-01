BEGIN;
CREATE TABLE public.ai_workspace_compactions (
  owner_uid uuid NOT NULL, chat_id uuid NOT NULL, scope_key text NOT NULL,
  summary text NOT NULL CHECK(length(btrim(summary)) BETWEEN 1 AND 1600),
  through_at timestamptz NOT NULL, through_id uuid NOT NULL,
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY(owner_uid,chat_id,scope_key),
  FOREIGN KEY(owner_uid,chat_id) REFERENCES public.ai_chats(user_id,id) ON DELETE CASCADE
);
ALTER TABLE public.ai_workspace_compactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_workspace_compactions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_workspace_compactions TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_workspace_compactions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION public.ai_workspace_compaction_snapshot(p_owner uuid,p_worker uuid,p_job uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; snap ai_agent_job_snapshots%ROWTYPE; saved ai_workspace_compactions%ROWTYPE;
  chat uuid; scope text; batch jsonb; cutoff_at timestamptz; cutoff_id uuid; token text;
BEGIN
  agent:=ai_agent_job_guard('context',p_owner,p_worker,p_job);
  SELECT chat_id INTO STRICT chat FROM ai_jobs WHERE id=p_job AND user_id=p_owner;
  IF chat IS NULL THEN RETURN NULL; END IF;
  IF (agent->>'restricted')::boolean IS TRUE THEN
    SELECT * INTO STRICT snap FROM ai_agent_job_snapshots WHERE job_id=p_job AND owner_uid=p_owner;
    scope:=md5(jsonb_build_array(snap.profile_id,snap.revision,snap.rules)::text);
  ELSE scope:='general'; END IF;
  SELECT * INTO saved FROM ai_workspace_compactions WHERE owner_uid=p_owner AND chat_id=chat AND scope_key=scope;
  WITH eligible AS (
    SELECT m.id,m.role,m.content,m.created_at FROM ai_chat_messages m
    JOIN ai_jobs j ON j.id=m.job_id AND j.user_id=m.user_id AND j.status='completed'
    LEFT JOIN ai_agent_job_snapshots s ON s.job_id=j.id AND s.owner_uid=p_owner
    WHERE m.user_id=p_owner AND m.chat_id=chat AND m.job_id<>p_job
      AND CASE WHEN scope='general' THEN s.job_id IS NULL
        ELSE s.profile_id=snap.profile_id AND s.revision=snap.revision AND s.rules=snap.rules END
  )
  SELECT created_at,id INTO cutoff_at,cutoff_id FROM eligible ORDER BY created_at DESC,id DESC OFFSET 11 LIMIT 1;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'at',x.created_at,'role',x.role,'content',left(x.content,1200))
    ORDER BY x.created_at,x.id),'[]'::jsonb) INTO batch FROM (
    SELECT m.id,m.role,m.content,m.created_at FROM ai_chat_messages m
    JOIN ai_jobs j ON j.id=m.job_id AND j.user_id=m.user_id AND j.status='completed'
    LEFT JOIN ai_agent_job_snapshots s ON s.job_id=j.id AND s.owner_uid=p_owner
    WHERE m.user_id=p_owner AND m.chat_id=chat AND m.job_id<>p_job
      AND CASE WHEN scope='general' THEN s.job_id IS NULL
        ELSE s.profile_id=snap.profile_id AND s.revision=snap.revision AND s.rules=snap.rules END
      AND (m.created_at,m.id)<(cutoff_at,cutoff_id)
      AND (saved.through_id IS NULL OR (m.created_at,m.id)>(saved.through_at,saved.through_id))
    ORDER BY m.created_at,m.id LIMIT 32
  ) x;
  IF jsonb_array_length(batch)>=12 THEN token:=md5(coalesce(saved.generation::text,'initial')||':'||batch::text);
  ELSE batch:='[]'::jsonb; END IF;
  RETURN jsonb_build_object('summary',coalesce(saved.summary,''),'token',token,'batch',batch,'scope',scope);
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_compaction_snapshot(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_workspace_compaction_snapshot(uuid,uuid,uuid) TO service_role;

CREATE FUNCTION public.ai_workspace_compaction_write(p_owner uuid,p_worker uuid,p_job uuid,p_token text,p_summary text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE snapshot jsonb; chat uuid; last_turn jsonb;
BEGIN
  SELECT chat_id INTO STRICT chat FROM ai_jobs WHERE id=p_job AND user_id=p_owner;
  PERFORM pg_advisory_xact_lock(hashtextextended(chat::text,19303));
  snapshot:=ai_workspace_compaction_snapshot(p_owner,p_worker,p_job);
  IF p_token IS NULL OR snapshot->>'token' IS DISTINCT FROM p_token OR
    length(btrim(coalesce(p_summary,''))) NOT BETWEEN 1 AND 1600 THEN RETURN false; END IF;
  last_turn:=snapshot->'batch'->-1;
  INSERT INTO ai_workspace_compactions(owner_uid,chat_id,scope_key,summary,through_at,through_id)
    VALUES(p_owner,chat,snapshot->>'scope',btrim(p_summary),(last_turn->>'at')::timestamptz,(last_turn->>'id')::uuid)
  ON CONFLICT(owner_uid,chat_id,scope_key) DO UPDATE SET summary=excluded.summary,through_at=excluded.through_at,
    through_id=excluded.through_id,generation=gen_random_uuid();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_compaction_write(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_workspace_compaction_write(uuid,uuid,uuid,text,text) TO service_role;

-- Editing or deleting source text invalidates the derived summaries.
CREATE FUNCTION public.ai_workspace_compaction_invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.chat_id::text,19303));
    DELETE FROM ai_workspace_compactions WHERE owner_uid=NEW.user_id AND chat_id=NEW.chat_id
      AND (NEW.created_at,NEW.id)<=(through_at,through_id);
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(OLD.chat_id::text,19303));
  IF TG_OP='DELETE' THEN
    DELETE FROM ai_workspace_compactions WHERE owner_uid=OLD.user_id AND chat_id=OLD.chat_id;
    RETURN OLD;
  END IF;
  IF (OLD.content,OLD.role,OLD.chat_id,OLD.created_at) IS DISTINCT FROM (NEW.content,NEW.role,NEW.chat_id,NEW.created_at) THEN
    DELETE FROM ai_workspace_compactions WHERE owner_uid=OLD.user_id AND chat_id=OLD.chat_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_workspace_compaction_invalidate AFTER INSERT OR UPDATE OF content,role,chat_id,created_at OR DELETE ON public.ai_chat_messages
  FOR EACH ROW EXECUTE FUNCTION public.ai_workspace_compaction_invalidate();
REVOKE ALL ON FUNCTION public.ai_workspace_compaction_invalidate() FROM PUBLIC,anon,authenticated;
COMMIT;
