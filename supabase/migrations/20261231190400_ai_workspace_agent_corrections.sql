BEGIN;
-- Store only reviewed changes to an existing internal agent's goal.
CREATE TABLE public.ai_workspace_agent_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_uid uuid NOT NULL, profile_id uuid NOT NULL,
  chat_id uuid, previous_goal text NOT NULL, next_goal text NOT NULL, revision integer NOT NULL,
  restored_from uuid, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner_uid,profile_id) REFERENCES public.ai_agent_profiles(owner_uid,id) ON DELETE CASCADE,
  UNIQUE(owner_uid,profile_id,revision)
);
ALTER TABLE public.ai_workspace_agent_corrections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_workspace_agent_corrections FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_workspace_agent_corrections TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_workspace_agent_corrections
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION public.ai_workspace_agent_correction(p_action text,p_chat uuid,p_revision integer DEFAULT NULL,
  p_goal text DEFAULT NULL,p_restore uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=auth.uid(); p ai_agent_profiles%ROWTYPE; old_change ai_workspace_agent_corrections%ROWTYPE;
  target text; previous text; history jsonb;
BEGIN
  IF own IS NULL OR omni_owner_for('admin') IS DISTINCT FROM own OR NOT business_module_enabled(own,'ai')
    THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF p_action IS NULL OR p_action NOT IN ('list','save','restore') THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  SELECT a.* INTO p FROM ai_agent_profiles a JOIN ai_chat_agent_bindings b
    ON b.owner_uid=a.owner_uid AND b.profile_id=a.id
    WHERE b.owner_uid=own AND b.chat_id=p_chat AND a.status='active' FOR UPDATE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'El chat no tiene un agente interno activo'; END IF;
  IF p_action<>'list' THEN
    IF p.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'El agente cambió. Recargá la propuesta.'; END IF;
    IF EXISTS(SELECT 1 FROM ai_jobs j JOIN ai_chat_agent_bindings b ON b.owner_uid=j.user_id AND b.chat_id=j.chat_id
      WHERE b.owner_uid=own AND b.profile_id=p.id AND j.status IN ('pending','processing'))
      THEN RAISE EXCEPTION 'Esperá a que terminen los turnos de este agente'; END IF;
    IF p_action='restore' THEN
      SELECT * INTO old_change FROM ai_workspace_agent_corrections
        WHERE owner_uid=own AND profile_id=p.id AND id=p_restore AND revision=p.revision;
      IF NOT FOUND THEN RAISE EXCEPTION 'La versión a restaurar ya no es la actual'; END IF;
      target:=old_change.previous_goal;
    ELSE target:=btrim(p_goal); END IF;
    IF length(coalesce(target,'')) NOT BETWEEN 2 AND 1200 OR target=p.goal
      THEN RAISE EXCEPTION 'Objetivo inválido o sin cambios'; END IF;
    IF p_action='save' AND (target ~* '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}' OR
      target ~* '(password|token|api[ _-]?key|contraseña|clave de acceso)[[:space:]]*[:=][[:space:]]*[^[:space:]]+')
      THEN RAISE EXCEPTION 'Quitá credenciales y datos de contacto del objetivo'; END IF;
    previous:=p.goal;
    UPDATE ai_agent_profiles SET goal=target,revision=revision+1,updated_at=now()
      WHERE owner_uid=own AND id=p.id RETURNING * INTO p;
    INSERT INTO ai_workspace_agent_corrections(owner_uid,profile_id,chat_id,previous_goal,next_goal,revision,restored_from)
      VALUES(own,p.id,p_chat,previous,target,p.revision,CASE WHEN p_action='restore' THEN p_restore ELSE NULL END);
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.revision DESC),'[]') INTO history FROM (
    SELECT id,previous_goal,next_goal,revision,restored_from,created_at FROM ai_workspace_agent_corrections
      WHERE owner_uid=own AND profile_id=p.id ORDER BY revision DESC LIMIT 20) c;
  RETURN jsonb_build_object('profile',to_jsonb(p),'history',history);
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_agent_correction(text,uuid,integer,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_workspace_agent_correction(text,uuid,integer,text,uuid) TO authenticated;

-- Goal-only corrections preserve the prior conversation without crossing a tool
-- permission or teaching-policy change. Other revisions break the chain.
CREATE OR REPLACE FUNCTION public.ai_agent_session_history(p_owner uuid,p_worker uuid,p_job uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; current_snapshot ai_agent_job_snapshots%ROWTYPE; result jsonb;
BEGIN
  agent:=ai_agent_job_guard('context',p_owner,p_worker,p_job);
  IF (agent->>'restricted')::boolean IS NOT TRUE THEN RETURN '[]'::jsonb; END IF;
  SELECT * INTO STRICT current_snapshot FROM ai_agent_job_snapshots WHERE job_id=p_job AND owner_uid=p_owner;
  WITH RECURSIVE permitted(revision,depth) AS (
    SELECT current_snapshot.revision,0
    UNION ALL
    SELECT r.revision-1,r.depth+1 FROM permitted r JOIN ai_workspace_agent_corrections c
      ON c.owner_uid=p_owner AND c.profile_id=current_snapshot.profile_id AND c.revision=r.revision
    WHERE r.depth<20
  ), recent AS (
    SELECT m.id,m.role,m.content,m.created_at FROM ai_chat_messages m
    JOIN ai_jobs j ON j.id=m.job_id AND j.user_id=m.user_id AND j.status='completed'
    JOIN ai_agent_job_snapshots previous ON previous.job_id=j.id AND previous.owner_uid=p_owner
    WHERE m.user_id=p_owner AND m.chat_id=(SELECT chat_id FROM ai_jobs WHERE id=p_job AND user_id=p_owner)
      AND m.job_id<>p_job AND previous.profile_id=current_snapshot.profile_id
      AND previous.revision IN (SELECT revision FROM permitted) AND previous.rules=current_snapshot.rules
    ORDER BY m.created_at DESC,m.id DESC LIMIT 24
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('role',role,'content',left(content,1200)) ORDER BY created_at,id),'[]'::jsonb)
    INTO result FROM recent;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_agent_session_history(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_agent_session_history(uuid,uuid,uuid) TO service_role;
COMMIT;
