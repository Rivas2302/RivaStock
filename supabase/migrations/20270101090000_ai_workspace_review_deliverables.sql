BEGIN;

CREATE FUNCTION public.ai_workspace_validate_goal_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.restored_from IS NULL THEN
    IF NEW.next_goal ~ '(\+?[0-9][[:space:]().-]*){10,}' THEN RAISE EXCEPTION 'Quitá datos personales del objetivo'; END IF;
    IF EXISTS(SELECT 1 FROM regexp_split_to_table(NEW.next_goal,chr(10)) AS line
      WHERE btrim(line)<>'' GROUP BY lower(regexp_replace(btrim(line),'[[:space:]]+',' ','g')) HAVING count(*)>1)
      THEN RAISE EXCEPTION 'El objetivo repite una regla'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_workspace_validate_goal_change BEFORE INSERT ON public.ai_workspace_agent_corrections
  FOR EACH ROW EXECUTE FUNCTION public.ai_workspace_validate_goal_change();

-- Private, explicitly reviewed reports. No automatic code changes or external messages.
CREATE TABLE public.ai_workspace_technical_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  chat_id uuid NOT NULL REFERENCES public.ai_chats(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.ai_chat_messages(id) ON DELETE CASCADE,
  scope text NOT NULL,
  reason text NOT NULL,
  reproduction text NOT NULL,
  expected text NOT NULL,
  actual text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_uid,message_id)
);
ALTER TABLE public.ai_workspace_technical_issues ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_workspace_technical_issues_read ON public.ai_workspace_technical_issues
  FOR SELECT TO authenticated USING (owner_uid=(SELECT auth.uid()));
REVOKE ALL ON public.ai_workspace_technical_issues FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.ai_workspace_technical_issues TO authenticated;
GRANT ALL ON public.ai_workspace_technical_issues TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_workspace_technical_issues
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION public.ai_workspace_report_issue(p_chat uuid,p_message uuid,p_scope text,p_reason text,
  p_reproduction text,p_expected text,p_actual text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=auth.uid(); saved uuid; combined text;
BEGIN
  IF own IS NULL OR omni_owner_for('admin') IS DISTINCT FROM own OR NOT business_module_enabled(own,'ai')
    THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT EXISTS(SELECT 1 FROM ai_chat_messages m JOIN ai_chat_agent_bindings b
    ON b.owner_uid=m.user_id AND b.chat_id=m.chat_id
    WHERE m.id=p_message AND m.user_id=own AND m.chat_id=p_chat AND m.role='assistant')
    THEN RAISE EXCEPTION 'Respuesta inválida'; END IF;
  IF length(btrim(coalesce(p_scope,''))) NOT BETWEEN 1 AND 200 OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 700
    OR length(btrim(coalesce(p_reproduction,''))) NOT BETWEEN 1 AND 1500
    OR length(btrim(coalesce(p_expected,''))) NOT BETWEEN 1 AND 700
    OR length(btrim(coalesce(p_actual,''))) NOT BETWEEN 1 AND 700 THEN RAISE EXCEPTION 'Incidencia inválida'; END IF;
  combined:=concat_ws(' ',p_scope,p_reason,p_reproduction,p_expected,p_actual);
  IF combined ~* '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}'
    OR combined ~* '(password|token|api[ _-]?key|contraseña|clave de acceso)[[:space:]]*[:=][[:space:]]*[^[:space:]]+'
    OR combined ~ '(\+?[0-9][[:space:]().-]*){10,}' THEN RAISE EXCEPTION 'Quitá datos personales y credenciales'; END IF;
  INSERT INTO ai_workspace_technical_issues(owner_uid,chat_id,message_id,scope,reason,reproduction,expected,actual)
    VALUES(own,p_chat,p_message,btrim(p_scope),btrim(p_reason),btrim(p_reproduction),btrim(p_expected),btrim(p_actual))
    ON CONFLICT(owner_uid,message_id) DO NOTHING RETURNING id INTO saved;
  IF saved IS NULL THEN SELECT id INTO saved FROM ai_workspace_technical_issues WHERE owner_uid=own AND message_id=p_message; END IF;
  RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.ai_workspace_report_issue(uuid,uuid,text,text,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_workspace_report_issue(uuid,uuid,text,text,text,text,text) TO authenticated;

-- Bounded snapshots of authorized read results, attached to the original tool call.
ALTER TABLE public.ai_tool_calls ADD COLUMN deliverable jsonb
  CHECK (deliverable IS NULL OR (jsonb_typeof(deliverable)='object' AND octet_length(deliverable::text)<=16000));
CREATE FUNCTION public.ai_tool_save_deliverable(p_owner uuid,p_call uuid,p_data jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR octet_length(p_data::text)>16000 THEN RETURN false; END IF;
  UPDATE ai_tool_calls c SET deliverable=p_data
    WHERE c.id=p_call AND c.user_id=p_owner AND c.ok
      AND c.tool IN ('productos_buscar','producto_ver','ventas_resumen','conocimiento_buscar',
        'categorias_listar','stock_movimientos','productos_mas_vendidos','ventas_listar','pedidos_listar')
      AND EXISTS(SELECT 1 FROM ai_jobs j WHERE j.id=c.job_id AND j.user_id=p_owner AND j.status='processing');
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.ai_tool_save_deliverable(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_save_deliverable(uuid,uuid,jsonb) TO service_role;

-- A repeated preview in the same turn must reuse its proposal, including a
-- cancelled or confirmed one. A new user turn can intentionally request a new record.
ALTER FUNCTION public.ai_action_propose(uuid,uuid,uuid,text,jsonb) RENAME TO ai_action_propose_before_workspace;
REVOKE ALL ON FUNCTION public.ai_action_propose_before_workspace(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_action_propose(p_owner uuid,p_job_id uuid,p_chat_id uuid,p_action_key text,p_params jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE existing ai_action_requests%ROWTYPE;
BEGIN
  PERFORM 1 FROM ai_jobs WHERE id=p_job_id AND user_id=p_owner AND chat_id=p_chat_id
    AND status='processing' AND provider='codex' AND cancel_requested_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La conversación ya no está activa'; END IF;
  SELECT * INTO existing FROM ai_action_requests WHERE user_id=p_owner AND job_id=p_job_id
    AND chat_id=p_chat_id AND action_key=p_action_key AND params=p_params
    ORDER BY created_at,id LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('request_id',existing.id,'expires_at',existing.expires_at,
    'estado',existing.action_state); END IF;
  RETURN ai_action_propose_before_workspace(p_owner,p_job_id,p_chat_id,p_action_key,p_params);
END $$;
REVOKE ALL ON FUNCTION public.ai_action_propose(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_action_propose(uuid,uuid,uuid,text,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.ai_agent_commercial_propose(p_owner uuid,p_worker uuid,p_job uuid,p_chat uuid,p_action text,p_params jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; result jsonb;
BEGIN
  agent:=ai_agent_commercial_guard(p_owner,p_worker,p_job,'proponer_desde_preview',p_action);
  result:=ai_action_propose(p_owner,p_job,p_chat,p_action,p_params);
  INSERT INTO ai_commercial_action_links VALUES((result->>'request_id')::uuid,p_owner,(agent->>'id')::uuid,(agent->>'revision')::integer)
    ON CONFLICT(request_id) DO NOTHING;
  RETURN result;
END $$;

-- Apply availability and price limits before pagination. The available stock
-- follows the same inventory holding used when confirming a commercial action.
CREATE OR REPLACE FUNCTION public.ai_tool_productos_buscar(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; v_min_stock numeric:=0; max_price numeric; page integer:=1;
BEGIN
  IF NOT (p_args ? 'stock_min' OR p_args ? 'precio_max') THEN
    RETURN ai_tool_read_impl(p_owner,'productos_buscar',p_args);
  END IF;
  IF p_owner IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object'
    OR NOT business_module_enabled(p_owner,'stock') THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF (p_args ? 'stock_min' AND (jsonb_typeof(p_args->'stock_min') IS DISTINCT FROM 'number'
      OR coalesce(p_args->>'stock_min','') !~ '^[0-9]{1,7}$'))
    OR (p_args ? 'precio_max' AND (jsonb_typeof(p_args->'precio_max') IS DISTINCT FROM 'number'
      OR coalesce(p_args->>'precio_max','') !~ '^[0-9]{1,12}$')) THEN RAISE EXCEPTION 'Filtros inválidos'; END IF;
  v_min_stock:=coalesce((p_args->>'stock_min')::numeric,0);
  max_price:=(p_args->>'precio_max')::numeric;
  page:=least(greatest(coalesce((p_args->>'pagina')::integer,1),1),1000);
  IF max_price IS NOT NULL AND max_price<=0 THEN RAISE EXCEPTION 'Precio inválido'; END IF;
  WITH candidates AS (
    SELECT p.id,p.name,coalesce(nullif(p.category,''),c.name) category,p.sale_price,p.min_stock,
      (nullif(p.image_url,'') IS NOT NULL OR coalesce(cardinality(p.images),0)>0) has_photo,
      CASE WHEN coalesce((SELECT holdings_enabled FROM inventory_operation_settings WHERE user_id=p_owner),false)
        THEN (SELECT h.stock FROM inventory_holdings h WHERE h.user_id=p_owner AND h.product_id=p.id
          AND h.inventory_owner_id=p.inventory_owner_id AND h.active LIMIT 1) ELSE p.stock END available
    FROM products p LEFT JOIN categories c ON c.id::text=p.category_id AND c.user_id=p.user_id
    WHERE p.user_id=p_owner AND NOT coalesce(p.catalog_only,false)
  ), matched AS (
    SELECT * FROM candidates WHERE available>=v_min_stock AND (max_price IS NULL OR sale_price<=max_price)
      AND (nullif(p_args->>'texto','') IS NULL OR name ILIKE '%'||(p_args->>'texto')||'%')
      AND (nullif(p_args->>'categoria','') IS NULL OR coalesce(category,'') ILIKE '%'||(p_args->>'categoria')||'%')
      AND (p_args->>'filtro' IS NULL OR (p_args->>'filtro'='sin_stock' AND available<=0)
        OR (p_args->>'filtro'='stock_bajo' AND available<=min_stock)
        OR (p_args->>'filtro'='sin_foto' AND NOT has_photo)
        OR (p_args->>'filtro'='sin_precio' AND sale_price<=0))
  ), numbered AS (
    SELECT *,row_number() OVER(ORDER BY CASE WHEN p_args->>'orden'='precio' THEN sale_price END,
      CASE WHEN p_args->>'orden'='stock' THEN available END,name,id) rn FROM matched
  )
  SELECT jsonb_build_object('total',(SELECT count(*) FROM matched),'pagina',page,'items',
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'nombre',name,'categoria',category,
      'precio_venta',sale_price,'stock',available,'stock_minimo',min_stock,'tiene_foto',has_photo) ORDER BY rn)
      FROM numbered WHERE rn>(page-1)*25 AND rn<=page*25),'[]'::jsonb)) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_tool_productos_buscar(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_productos_buscar(uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
