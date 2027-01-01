-- Additional business reads exposed to internal agents through the same gateway.
BEGIN;
INSERT INTO public.ai_agent_capabilities(name,description,module,risk) VALUES
 ('presupuestos_listar','Consultar presupuestos','quotes','read'),
 ('proveedores_buscar','Buscar proveedores','suppliers','read'),
 ('compras_proveedor_listar','Consultar pedidos a proveedores','supplierOrders','read'),
 ('ingresos_stock_listar','Consultar ingresos de mercadería','intake','read'),
 ('cuenta_cliente_movimientos','Consultar cuentas corrientes de clientes','customers','read')
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ai_tool_business_read(p_owner uuid,p_tool text,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_module text;
  v_text text := nullif(btrim(p_args->>'texto'),'');
  v_page integer := coalesce((p_args->>'pagina')::integer,1);
  v_from date;
  v_until date;
  v_result jsonb;
BEGIN
  v_module := CASE p_tool WHEN 'presupuestos_listar' THEN 'quotes' WHEN 'proveedores_buscar' THEN 'suppliers'
    WHEN 'compras_proveedor_listar' THEN 'supplierOrders' WHEN 'ingresos_stock_listar' THEN 'intake'
    WHEN 'cuenta_cliente_movimientos' THEN 'customers' END;
  IF p_owner IS NULL OR v_module IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object'
    OR v_page NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Consulta inválida'; END IF;
  IF NOT public.business_module_enabled(p_owner,v_module) THEN
    RAISE EXCEPTION 'El módulo necesario no está incluido en el plan';
  END IF;
  IF (p_args ? 'desde') <> (p_args ? 'hasta') THEN RAISE EXCEPTION 'Indicá ambas fechas'; END IF;
  IF p_args ? 'desde' THEN
    IF coalesce(p_args->>'desde','') !~ '^\d{4}-\d{2}-\d{2}$'
      OR coalesce(p_args->>'hasta','') !~ '^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'Período inválido'; END IF;
    v_from := (p_args->>'desde')::date;
    v_until := (p_args->>'hasta')::date;
    IF v_until < v_from OR v_until-v_from > 365 THEN RAISE EXCEPTION 'El período debe estar dentro de 366 días'; END IF;
  END IF;
  IF p_tool='presupuestos_listar' THEN
    WITH filtered AS MATERIALIZED (
      SELECT q.id,q.created_at AS sort_key,jsonb_build_object('id',q.id,'numero',left(q.number,80),'cliente',left(q.client_name,120),'estado',q.status,'total',q.total,'fecha',(q.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,'vence',q.expires_at::date) AS item
      FROM public.quotes q WHERE q.user_id=p_owner
        AND (v_text IS NULL OR strpos(lower(coalesce(q.number,'') || ' ' || coalesce(q.client_name,'')),lower(v_text))>0) AND (v_from IS NULL OR (q.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date BETWEEN v_from AND v_until)
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'pagina',v_page,
      'items',coalesce((SELECT jsonb_agg(item ORDER BY sort_key DESC,id DESC)
        FROM (SELECT * FROM filtered ORDER BY sort_key DESC,id DESC LIMIT 8 OFFSET ((v_page-1)*8)) page),'[]'::jsonb))
      INTO v_result;
  ELSIF p_tool='proveedores_buscar' THEN
    WITH filtered AS MATERIALIZED (
      SELECT q.id,q.created_at AS sort_key,jsonb_build_object('id',q.id,'nombre',left(q.name,120),'contacto',left(q.contact_name,100),'telefono',left(q.phone,60),'email',left(q.email,120),'categoria',left(q.category,100),'condiciones_pago',left(q.payment_terms,160),'activo',q.is_active) AS item
      FROM public.suppliers q WHERE q.user_id=p_owner
        AND (v_text IS NULL OR strpos(lower(coalesce(q.name,'') || ' ' || coalesce(q.category,'') || ' ' || coalesce(q.contact_name,'')),lower(v_text))>0)
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'pagina',v_page,
      'items',coalesce((SELECT jsonb_agg(item ORDER BY sort_key DESC,id DESC)
        FROM (SELECT * FROM filtered ORDER BY sort_key DESC,id DESC LIMIT 4 OFFSET ((v_page-1)*4)) page),'[]'::jsonb))
      INTO v_result;
  ELSIF p_tool='compras_proveedor_listar' THEN
    WITH filtered AS MATERIALIZED (
      SELECT q.id,q.ordered_on AS sort_key,jsonb_build_object('id',q.id,'proveedor',left(q.supplier_name,120),'fecha',q.ordered_on,'referencia',left(q.reference,120),'estado',q.status,'seguimiento',q.tracking_number,'notas',left(q.notes,120)) AS item
      FROM public.supplier_orders q WHERE q.user_id=p_owner
        AND (v_text IS NULL OR strpos(lower(coalesce(q.supplier_name,'') || ' ' || coalesce(q.reference,'')),lower(v_text))>0) AND (v_from IS NULL OR q.ordered_on BETWEEN v_from AND v_until)
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'pagina',v_page,
      'items',coalesce((SELECT jsonb_agg(item ORDER BY sort_key DESC,id DESC)
        FROM (SELECT * FROM filtered ORDER BY sort_key DESC,id DESC LIMIT 8 OFFSET ((v_page-1)*8)) page),'[]'::jsonb))
      INTO v_result;
  ELSIF p_tool='ingresos_stock_listar' THEN
    WITH filtered AS MATERIALIZED (
      SELECT q.id,q.date AS sort_key,jsonb_build_object('id',q.id,'producto',left(q.product_name,120),'fecha',q.date,'cantidad',q.quantity,'precio_compra',q.purchase_price,'proveedor',left(q.supplier,120)) AS item
      FROM public.stock_intakes q WHERE q.user_id=p_owner
        AND (v_text IS NULL OR strpos(lower(coalesce(q.product_name,'') || ' ' || coalesce(q.supplier,'')),lower(v_text))>0) AND (v_from IS NULL OR q.date BETWEEN v_from AND v_until)
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'pagina',v_page,
      'items',coalesce((SELECT jsonb_agg(item ORDER BY sort_key DESC,id DESC)
        FROM (SELECT * FROM filtered ORDER BY sort_key DESC,id DESC LIMIT 8 OFFSET ((v_page-1)*8)) page),'[]'::jsonb))
      INTO v_result;
  ELSIF p_tool='cuenta_cliente_movimientos' THEN
    WITH filtered AS MATERIALIZED (
      SELECT q.id,q.date AS sort_key,jsonb_build_object('id',q.id,'cliente_id',q.customer_id,'cliente',left(c.name,120),'fecha',q.date,'tipo',q.type,'monto',q.amount,'medio',q.payment_method,'descripcion',left(q.description,160),'venta_id',q.related_sale_id) AS item
      FROM public.customer_transactions q LEFT JOIN public.customers c ON c.id=q.customer_id AND c.user_id=q.user_id WHERE q.user_id=p_owner
        AND (v_text IS NULL OR strpos(lower(coalesce(c.name,'') || ' ' || coalesce(q.description,'')),lower(v_text))>0) AND (v_from IS NULL OR q.date BETWEEN v_from AND v_until) AND ((p_args->>'customer_id') IS NULL OR q.customer_id=(p_args->>'customer_id')::uuid)
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'pagina',v_page,
      'items',coalesce((SELECT jsonb_agg(item ORDER BY sort_key DESC,id DESC)
        FROM (SELECT * FROM filtered ORDER BY sort_key DESC,id DESC LIMIT 8 OFFSET ((v_page-1)*8)) page),'[]'::jsonb))
      INTO v_result;
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.ai_tool_business_read(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.ai_tool_presupuestos_listar(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_business_read(p_owner,'presupuestos_listar',p_args)
$$;
REVOKE ALL ON FUNCTION public.ai_tool_presupuestos_listar(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_presupuestos_listar(uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.ai_tool_proveedores_buscar(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_business_read(p_owner,'proveedores_buscar',p_args)
$$;
REVOKE ALL ON FUNCTION public.ai_tool_proveedores_buscar(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_proveedores_buscar(uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.ai_tool_compras_proveedor_listar(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_business_read(p_owner,'compras_proveedor_listar',p_args)
$$;
REVOKE ALL ON FUNCTION public.ai_tool_compras_proveedor_listar(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_compras_proveedor_listar(uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.ai_tool_ingresos_stock_listar(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_business_read(p_owner,'ingresos_stock_listar',p_args)
$$;
REVOKE ALL ON FUNCTION public.ai_tool_ingresos_stock_listar(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_ingresos_stock_listar(uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.ai_tool_cuenta_cliente_movimientos(p_owner uuid,p_args jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_tool_business_read(p_owner,'cuenta_cliente_movimientos',p_args)
$$;
REVOKE ALL ON FUNCTION public.ai_tool_cuenta_cliente_movimientos(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_tool_cuenta_cliente_movimientos(uuid,jsonb) TO service_role;
COMMIT;
