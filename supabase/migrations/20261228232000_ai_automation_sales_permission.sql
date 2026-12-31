-- Revalidate sales access for both previews and scheduled executions.
BEGIN;
CREATE OR REPLACE FUNCTION public.ai_internal_automation_preview(p_owner uuid,p_kind text,p_threshold integer,p_day date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF p_kind='weekly_sales' THEN
    IF NOT business_module_enabled(p_owner,'sales') THEN RAISE EXCEPTION 'Sin acceso a Ventas'; END IF;
    RETURN ai_tool_read_impl(p_owner,'ventas_resumen',jsonb_build_object('desde',p_day-6,'hasta',p_day));
  ELSIF p_kind='low_stock' THEN
    IF NOT business_module_enabled(p_owner,'stock') THEN RAISE EXCEPTION 'Sin acceso a Stock'; END IF;
    RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.nombre,x.id) FROM (
      SELECT id,name AS nombre,stock FROM products WHERE user_id=p_owner AND stock<p_threshold
        ORDER BY name,id LIMIT 100) x),'[]'::jsonb),
      'total',(SELECT count(*) FROM products WHERE user_id=p_owner AND stock<p_threshold));
  END IF;
  RAISE EXCEPTION 'Tipo inválido';
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
