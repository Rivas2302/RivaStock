-- Internal agents use the existing Codex tool gateway. No external channel or
-- write capability is granted by this registry.
BEGIN;
CREATE TABLE public.ai_agent_capabilities (
  name text PRIMARY KEY, description text NOT NULL, module text, risk text NOT NULL CHECK(risk='read')
);
INSERT INTO ai_agent_capabilities VALUES
 ('negocio_resumen','Resumen del negocio',NULL,'read'),
 ('productos_buscar','Buscar productos','stock','read'),
 ('producto_ver','Ver producto','stock','read'),
 ('categorias_listar','Listar categorías',NULL,'read'),
 ('ventas_resumen','Resumir ventas','sales','read'),
 ('ventas_listar','Listar ventas','sales','read'),
 ('productos_mas_vendidos','Productos más vendidos','sales','read'),
 ('pedidos_listar','Listar pedidos','orders','read'),
 ('pedido_ver','Ver pedido','orders','read'),
 ('clientes_buscar','Buscar clientes','customers','read'),
 ('catalogo_config','Consultar catálogo',NULL,'read'),
 ('lista_revendedores_buscar','Buscar lista de revendedores','resellers','read'),
 ('stock_movimientos','Consultar movimientos de stock','stock','read');
INSERT INTO ai_agent_capabilities VALUES ('conocimiento_buscar','Buscar documentos autorizados','knowledge','read');
CREATE TABLE public.ai_agent_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 2 AND 80),
  goal text NOT NULL CHECK(length(btrim(goal)) BETWEEN 2 AND 1200),
  destination text NOT NULL CHECK(destination IN ('ventas','marketing','stock','administracion','interno')),
  tools text[] NOT NULL DEFAULT '{}', model text NOT NULL DEFAULT 'gpt-6-luna'
    CHECK(model IN ('gpt-6-luna','gpt-6.1-sol','gpt-6-astra')),
  effort text NOT NULL DEFAULT 'xhigh' CHECK(effort IN ('low','medium','high','xhigh')),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','paused','archived')),
  revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_uid,id)
);
CREATE TABLE public.ai_chat_agent_bindings (
  owner_uid uuid NOT NULL, chat_id uuid NOT NULL, profile_id uuid NOT NULL,
  PRIMARY KEY(owner_uid,chat_id),
  FOREIGN KEY(owner_uid,chat_id) REFERENCES public.ai_chats(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_uid,profile_id) REFERENCES public.ai_agent_profiles(owner_uid,id) ON DELETE CASCADE
);
CREATE TABLE public.ai_agent_job_snapshots (
  job_id uuid PRIMARY KEY REFERENCES public.ai_jobs(id) ON DELETE CASCADE,
  owner_uid uuid NOT NULL, profile_id uuid NOT NULL, revision integer NOT NULL, rules jsonb NOT NULL
);
ALTER TABLE ai_agent_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_agent_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_chat_agent_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_agent_job_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_agent_capabilities,ai_agent_profiles,ai_chat_agent_bindings,ai_agent_job_snapshots FROM PUBLIC,anon,authenticated;
GRANT SELECT ON ai_agent_capabilities TO service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_agent_profiles,ai_chat_agent_bindings,ai_agent_job_snapshots TO service_role;

CREATE FUNCTION public.ai_agent_profile_manage(p_action text,p_id uuid DEFAULT NULL,p_data jsonb DEFAULT NULL,
  p_revision integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); p ai_agent_profiles%ROWTYPE; tools_list text[]; result jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'El módulo IA no está disponible'; END IF;
  IF p_action NOT IN ('list','create','edit','activate','pause','archive') THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  IF p_action<>'list' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,924));
    IF p_action<>'create' THEN
      SELECT * INTO p FROM ai_agent_profiles WHERE owner_uid=own AND id=p_id FOR UPDATE;
      IF NOT FOUND OR p.revision IS DISTINCT FROM p_revision OR p.status='archived'
        THEN RAISE EXCEPTION 'El agente cambió o no está disponible'; END IF;
    END IF;
    IF p_action IN ('create','edit') THEN
      IF jsonb_typeof(p_data->'tools') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'tools')>20
        THEN RAISE EXCEPTION 'Herramientas inválidas'; END IF;
      SELECT coalesce(array_agg(DISTINCT value),'{}') INTO tools_list FROM jsonb_array_elements_text(p_data->'tools');
      IF EXISTS(SELECT 1 FROM unnest(tools_list) t WHERE NOT EXISTS(SELECT 1 FROM ai_agent_capabilities c WHERE c.name=t))
        OR length(btrim(coalesce(p_data->>'name',''))) NOT BETWEEN 2 AND 80
        OR length(btrim(coalesce(p_data->>'goal',''))) NOT BETWEEN 2 AND 1200
        OR coalesce(p_data->>'destination','') NOT IN ('ventas','marketing','stock','administracion','interno')
        OR coalesce(p_data->>'model','') NOT IN ('gpt-6-luna','gpt-6.1-sol','gpt-6-astra')
        OR coalesce(p_data->>'effort','') NOT IN ('low','medium','high','xhigh')
        THEN RAISE EXCEPTION 'Configuración inválida'; END IF;
      IF p_action='create' THEN
        INSERT INTO ai_agent_profiles(owner_uid,name,goal,destination,tools,model,effort)
          VALUES(own,btrim(p_data->>'name'),btrim(p_data->>'goal'),p_data->>'destination',tools_list,
            p_data->>'model',p_data->>'effort');
      ELSE
        UPDATE ai_agent_profiles SET name=btrim(p_data->>'name'),goal=btrim(p_data->>'goal'),
          destination=p_data->>'destination',tools=tools_list,model=p_data->>'model',effort=p_data->>'effort',
          status=CASE WHEN status='active' THEN 'paused' ELSE status END,revision=revision+1,updated_at=now()
          WHERE id=p.id;
      END IF;
    ELSE
      UPDATE ai_agent_profiles SET status=CASE p_action WHEN 'activate' THEN 'active'
        WHEN 'pause' THEN 'paused' ELSE 'archived' END,revision=revision+1,updated_at=now() WHERE id=p.id;
    END IF;
  END IF;
  SELECT jsonb_build_object('profiles',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.name)
    FROM ai_agent_profiles x WHERE x.owner_uid=own),'[]'),
    'capabilities',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name) FROM ai_agent_capabilities c),'[]')) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_agent_profile_manage(text,uuid,jsonb,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_agent_profile_manage(text,uuid,jsonb,integer) TO authenticated;

CREATE FUNCTION public.ai_chat_agent_manage(p_chat uuid,p_profile uuid DEFAULT NULL,p_change boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); result jsonb;
BEGIN
  IF own IS NULL OR auth.uid() IS DISTINCT FROM own OR NOT EXISTS(
    SELECT 1 FROM ai_chats WHERE user_id=own AND id=p_chat AND provider='codex')
    THEN RAISE EXCEPTION 'Chat inválido o sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'El módulo IA no está disponible'; END IF;
  IF p_change THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_chat::text,925));
    IF EXISTS(SELECT 1 FROM ai_jobs WHERE user_id=own AND chat_id=p_chat AND status IN ('pending','processing'))
      THEN RAISE EXCEPTION 'Esperá a que termine el turno'; END IF;
    IF p_profile IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ai_agent_profiles
      WHERE owner_uid=own AND id=p_profile AND status='active') THEN RAISE EXCEPTION 'Agente no disponible'; END IF;
    DELETE FROM ai_chat_agent_bindings WHERE owner_uid=own AND chat_id=p_chat;
    IF p_profile IS NOT NULL THEN
      INSERT INTO ai_chat_agent_bindings VALUES(own,p_chat,p_profile);
    END IF;
    UPDATE ai_chats SET provider_session_id=NULL WHERE user_id=own AND id=p_chat;
  END IF;
  SELECT to_jsonb(profile_id) INTO result FROM ai_chat_agent_bindings WHERE owner_uid=own AND chat_id=p_chat;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_chat_agent_manage(uuid,uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_chat_agent_manage(uuid,uuid,boolean) TO authenticated;

-- The gateway checks the binding again on every tool call and before saving.
CREATE FUNCTION public.ai_agent_job_guard(p_action text,p_owner uuid,p_worker uuid,p_job uuid,p_tool text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j ai_jobs%ROWTYPE; p ai_agent_profiles%ROWTYPE; snap ai_agent_job_snapshots%ROWTYPE;
  bound uuid; current_rules jsonb;
BEGIN
  IF p_action NOT IN ('context','tool','complete') THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  SELECT * INTO j FROM ai_jobs WHERE id=p_job AND user_id=p_owner AND worker_id=p_worker AND status='processing';
  IF NOT FOUND THEN RAISE EXCEPTION 'Tarea inválida'; END IF;
  SELECT profile_id INTO bound FROM ai_chat_agent_bindings WHERE owner_uid=p_owner AND chat_id=j.chat_id;
  SELECT * INTO snap FROM ai_agent_job_snapshots WHERE job_id=p_job;
  IF bound IS NULL THEN
    IF FOUND THEN RAISE EXCEPTION 'La asignación del agente cambió'; END IF;
    RETURN '{"restricted":false}'::jsonb;
  END IF;
  PERFORM business_require_active(p_owner);
  IF NOT business_module_enabled(p_owner,'ai') THEN RAISE EXCEPTION 'El módulo IA no está disponible'; END IF;
  SELECT * INTO p FROM ai_agent_profiles WHERE owner_uid=p_owner AND id=bound AND status='active';
  IF NOT FOUND OR j.provider<>'codex' THEN RAISE EXCEPTION 'Agente pausado o inválido'; END IF;
  current_rules:=ai_teaching_rules(p_owner,p.destination);
  IF p_action='context' THEN
    INSERT INTO ai_agent_job_snapshots(job_id,owner_uid,profile_id,revision,rules) VALUES(p_job,p_owner,p.id,p.revision,current_rules)
      ON CONFLICT(job_id) DO NOTHING;
    SELECT * INTO snap FROM ai_agent_job_snapshots WHERE job_id=p_job;
  END IF;
  IF snap.job_id IS NULL OR snap.owner_uid<>p_owner OR snap.profile_id<>p.id OR snap.revision<>p.revision
    OR snap.rules IS DISTINCT FROM current_rules
    THEN RAISE EXCEPTION 'La configuración del agente cambió'; END IF;
  IF p_action='tool' AND (p_tool IS NULL OR NOT p_tool=ANY(p.tools))
    THEN RAISE EXCEPTION 'Herramienta no autorizada'; END IF;
  RETURN jsonb_build_object('restricted',true,'id',p.id,'name',p.name,'goal',p.goal,'destination',p.destination,
    'tools',p.tools,'model',p.model,'effort',p.effort,'revision',p.revision,
    'rules',current_rules);
END $$;
REVOKE ALL ON FUNCTION ai_agent_job_guard(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_agent_job_guard(text,uuid,uuid,uuid,text) TO service_role;

-- Restricted agents can retrieve only versions granted to their destination.
CREATE FUNCTION public.ai_agent_knowledge_search(p_owner uuid,p_worker uuid,p_job_id uuid,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE agent jsonb; dest text; ids jsonb; embedding extensions.vector; items jsonb;
BEGIN
  agent:=ai_agent_job_guard('tool',p_owner,p_worker,p_job_id,'conocimiento_buscar');
  IF coalesce((agent->>'restricted')::boolean,false) IS NOT TRUE
    OR NOT business_module_enabled(p_owner,'knowledge') THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  dest:=agent->>'destination';
  IF jsonb_typeof(p_args->'consulta') IS DISTINCT FROM 'string'
    OR length(btrim(p_args->>'consulta')) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'Consulta inválida'; END IF;
  IF p_args ? '__embedding' THEN
    IF jsonb_typeof(p_args->'__embedding') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_args->'__embedding')<>384 THEN RAISE EXCEPTION 'Vector inválido'; END IF;
    embedding:=(p_args->'__embedding')::text::extensions.vector;
  END IF;
  SELECT coalesce(jsonb_agg(g.document_id::text),'[]') INTO ids
    FROM ai_document_source_grants g JOIN knowledge_documents d ON d.user_id=g.owner_uid AND d.id=g.document_id
    WHERE g.owner_uid=p_owner AND g.destination=dest AND d.status='published' AND d.rag_enabled
      AND d.index_status='ready' AND d.published_version_id=g.version_id AND d.indexed_version_id=g.version_id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('document_id',m.document_id,'version_id',m.version_id,
    'title',m.title,'section_path',m.section_path,'content',left(m.content,1200),'score',m.score)
    ORDER BY m.score DESC),'[]') INTO items
    FROM knowledge_match_chunks(p_owner,embedding,btrim(p_args->>'consulta'),8,
      jsonb_build_object('document_ids',ids),NULL) m
    WHERE (m.text_rank>0 OR coalesce(m.similarity,0)>=0.75)
      AND EXISTS(SELECT 1 FROM ai_document_source_grants g WHERE g.owner_uid=p_owner
        AND g.destination=dest AND g.document_id=m.document_id AND g.version_id=m.version_id);
  RETURN jsonb_build_object('items',items);
END $$;
REVOKE ALL ON FUNCTION ai_agent_knowledge_search(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_agent_knowledge_search(uuid,uuid,uuid,jsonb) TO service_role;

-- Apply the platform suspension guard to newly introduced tenant tables.
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_agent_profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_chat_agent_bindings
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_agent_job_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
COMMIT;
