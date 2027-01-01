-- Cash reads are scoped to the authenticated worker's business by the tool gateway.
-- No cash records are created or changed by these functions.
BEGIN;

INSERT INTO public.ai_agent_capabilities(name,description,module,risk) VALUES
  ('caja_resumen','Resumir ingresos y gastos de caja','cash','read'),
  ('caja_movimientos','Consultar movimientos de caja','cash','read'),
  ('caja_cierres','Consultar cierres de caja','cash','read')
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ai_tool_cash_read(p_owner uuid, p_tool text, p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_from date;
  v_until date;
  v_page integer;
  v_result jsonb;
  v_type text := p_args->>'tipo';
  v_status text := p_args->>'estado';
  v_category text := nullif(btrim(p_args->>'categoria'), '');
  v_text text := nullif(btrim(p_args->>'texto'), '');
  v_method text := nullif(btrim(p_args->>'medio'), '');
BEGIN
  IF p_owner IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object'
    OR p_tool NOT IN ('caja_resumen','caja_movimientos','caja_cierres') THEN
    RAISE EXCEPTION 'Solicitud de caja inválida';
  END IF;
  IF NOT public.business_module_enabled(p_owner, 'cash') THEN
    RAISE EXCEPTION 'El módulo necesario no está incluido en el plan';
  END IF;
  IF coalesce(p_args->>'desde','') !~ '^\d{4}-\d{2}-\d{2}$'
    OR coalesce(p_args->>'hasta','') !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RAISE EXCEPTION 'Indicá un período válido';
  END IF;
  v_from := (p_args->>'desde')::date;
  v_until := (p_args->>'hasta')::date;
  IF v_until < v_from OR v_until - v_from > 365 THEN
    RAISE EXCEPTION 'El período debe estar dentro de 366 días';
  END IF;
  v_page := coalesce((p_args->>'pagina')::integer, 1);
  IF v_page NOT BETWEEN 1 AND 1000 OR (v_type IS NOT NULL AND v_type NOT IN ('Ingreso','Gasto'))
    OR (v_status IS NOT NULL AND v_status NOT IN ('Pagado','Pendiente')) THEN
    RAISE EXCEPTION 'Filtros de caja inválidos';
  END IF;

  IF p_tool = 'caja_resumen' THEN
    WITH ledger AS MATERIALIZED (
      SELECT type, status, amount, coalesce(nullif(btrim(category),''),'Sin categoría') AS category,
        coalesce(nullif(btrim(payment_method),''),'Sin medio') AS method,
        coalesce(nullif(btrim(description),''),'Sin descripción') AS description
      FROM public.cash_flow WHERE user_id = p_owner AND date BETWEEN v_from AND v_until
    ), categories AS (
      SELECT category, sum(amount) AS amount, count(*) AS count FROM ledger
      WHERE type='Gasto' AND status='Pagado' GROUP BY category
    ), expenses AS (
      SELECT category, description, sum(amount) AS amount, count(*) AS count FROM ledger
      WHERE type='Gasto' AND status='Pagado' GROUP BY category, description
    ), methods AS (
      SELECT method,
        coalesce(sum(amount) FILTER (WHERE type='Ingreso' AND status='Pagado'),0) AS income,
        coalesce(sum(amount) FILTER (WHERE type='Gasto' AND status='Pagado'),0) AS expense
      FROM ledger GROUP BY method
    )
    SELECT jsonb_build_object(
      'desde',v_from,'hasta',v_until,
      'ingresos_pagados',coalesce(sum(amount) FILTER (WHERE type='Ingreso' AND status='Pagado'),0),
      'gastos_pagados',coalesce(sum(amount) FILTER (WHERE type='Gasto' AND status='Pagado'),0),
      'diferencia_periodo',coalesce(sum(amount) FILTER (WHERE type='Ingreso' AND status='Pagado'),0)
        - coalesce(sum(amount) FILTER (WHERE type='Gasto' AND status='Pagado'),0),
      'ingresos_pendientes',coalesce(sum(amount) FILTER (WHERE type='Ingreso' AND status='Pendiente'),0),
      'gastos_pendientes',coalesce(sum(amount) FILTER (WHERE type='Gasto' AND status='Pendiente'),0),
      'cantidad_movimientos',count(*),
      'gastos_por_categoria',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'categoria',left(category,80),'monto',amount,'cantidad',count) ORDER BY amount DESC, category)
        FROM (SELECT * FROM categories ORDER BY amount DESC, category LIMIT 12) q),'[]'::jsonb),
      'categorias_totales',(SELECT count(*) FROM categories),
      'principales_gastos',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'descripcion',left(description,100),'categoria',left(category,80),'monto',amount,'cantidad',count)
        ORDER BY amount DESC, description, category)
        FROM (SELECT * FROM expenses ORDER BY amount DESC, description, category LIMIT 8) q),'[]'::jsonb),
      'gastos_distintos',(SELECT count(*) FROM expenses),
      'por_medio',coalesce((SELECT jsonb_agg(jsonb_build_object('medio',left(method,40),
        'ingresos_pagados',income,'gastos_pagados',expense) ORDER BY method) FROM methods),'[]'::jsonb)
    ) INTO v_result FROM ledger;
    RETURN v_result;
  ELSIF p_tool = 'caja_movimientos' THEN
    WITH filtered AS MATERIALIZED (
      SELECT id,date,type,source,description,category,amount,payment_method,status,sale_id,notes,created_at
      FROM public.cash_flow WHERE user_id=p_owner AND date BETWEEN v_from AND v_until
        AND (v_type IS NULL OR type=v_type) AND (v_status IS NULL OR status=v_status)
        AND (v_category IS NULL OR lower(btrim(category))=lower(v_category))
        AND (v_method IS NULL OR lower(btrim(payment_method))=lower(v_method))
        AND (v_text IS NULL OR strpos(lower(coalesce(description,'')),lower(v_text))>0
          OR strpos(lower(coalesce(category,'')),lower(v_text))>0)
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'pagina',v_page,
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'fecha',date,'tipo',type,
        'origen',source,'descripcion',left(description,100),'categoria',left(category,80),
        'monto',amount,'medio',payment_method,'estado',status,'venta_id',sale_id,'notas',left(notes,80))
        ORDER BY date DESC, created_at DESC, id DESC)
        FROM (SELECT * FROM filtered ORDER BY date DESC,created_at DESC,id DESC
          LIMIT 8 OFFSET ((v_page-1)*8)) q),'[]'::jsonb)) INTO v_result;
    RETURN v_result;
  ELSE
    WITH filtered AS MATERIALIZED (
      SELECT id,date,expected_cash,counted_cash,difference,notes,created_at FROM public.cash_closings
      WHERE user_id=p_owner AND date BETWEEN v_from AND v_until
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'pagina',v_page,
      'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'fecha',date,'efectivo_esperado',expected_cash,
        'efectivo_contado',counted_cash,'diferencia',difference,'notas',left(notes,80))
        ORDER BY date DESC,created_at DESC,id DESC)
        FROM (SELECT * FROM filtered ORDER BY date DESC,created_at DESC,id DESC
          LIMIT 8 OFFSET ((v_page-1)*8)) q),'[]'::jsonb)) INTO v_result;
    RETURN v_result;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.ai_tool_cash_read(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.ai_tool_caja_resumen(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_cash_read(p_owner,'caja_resumen',p_args)
$$;
CREATE OR REPLACE FUNCTION public.ai_tool_caja_movimientos(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_cash_read(p_owner,'caja_movimientos',p_args)
$$;
CREATE OR REPLACE FUNCTION public.ai_tool_caja_cierres(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_cash_read(p_owner,'caja_cierres',p_args)
$$;
REVOKE ALL ON FUNCTION public.ai_tool_caja_resumen(uuid,jsonb),
  public.ai_tool_caja_movimientos(uuid,jsonb), public.ai_tool_caja_cierres(uuid,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_caja_resumen(uuid,jsonb),
  public.ai_tool_caja_movimientos(uuid,jsonb), public.ai_tool_caja_cierres(uuid,jsonb) TO service_role;

-- Accept all registered tools when explicitly selected in an agent profile.
CREATE OR REPLACE FUNCTION public.ai_agent_profile_manage(p_action text,p_id uuid DEFAULT NULL,p_data jsonb DEFAULT NULL,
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
      IF jsonb_typeof(p_data->'tools') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'tools')>(SELECT count(*) FROM public.ai_agent_capabilities)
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

CREATE OR REPLACE FUNCTION public.ai_chat_agent_manage(p_chat uuid,p_profile uuid DEFAULT NULL,p_change boolean DEFAULT false)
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


COMMIT;
