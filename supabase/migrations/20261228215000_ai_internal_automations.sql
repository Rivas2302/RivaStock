-- Internal reports only. No external dispatch, stock mutation or publication.
BEGIN;
CREATE TABLE public.ai_internal_automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 2 AND 80),
  kind text NOT NULL CHECK(kind IN ('weekly_sales','low_stock')),
  timezone text NOT NULL, weekday integer NOT NULL CHECK(weekday BETWEEN 0 AND 6),
  hour integer NOT NULL CHECK(hour BETWEEN 0 AND 23), threshold integer NOT NULL CHECK(threshold BETWEEN 1 AND 1000000),
  active boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1,
  last_checked timestamptz, retry_after timestamptz, last_error text, last_period text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.ai_internal_automation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid NOT NULL,automation_id uuid NOT NULL REFERENCES ai_internal_automations(id) ON DELETE CASCADE,
  event_key text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(automation_id,event_key)
);
CREATE TABLE public.ai_internal_stock_state (
  automation_id uuid NOT NULL REFERENCES ai_internal_automations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,below boolean NOT NULL,sequence integer NOT NULL DEFAULT 0,
  PRIMARY KEY(automation_id,product_id)
);
ALTER TABLE ai_internal_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_internal_automation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_internal_stock_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_internal_automations,ai_internal_automation_runs,ai_internal_stock_state FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_internal_automations,ai_internal_automation_runs,ai_internal_stock_state TO service_role;

CREATE FUNCTION public.ai_internal_automation_preview(p_owner uuid,p_kind text,p_threshold integer,p_day date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF p_kind='weekly_sales' THEN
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
REVOKE ALL ON FUNCTION ai_internal_automation_preview(uuid,text,integer,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_internal_automation_preview(uuid,text,integer,date) TO service_role;

CREATE FUNCTION public.ai_internal_automation_manage(p_action text,p_id uuid DEFAULT NULL,p_data jsonb DEFAULT NULL,
  p_revision integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); a ai_internal_automations%ROWTYPE; tz text; k text; result jsonb;
  d integer; h integer; threshold_value integer; scheduled boolean;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT business_module_enabled(own,'ai') OR NOT business_module_enabled(own,'automation')
    THEN RAISE EXCEPTION 'Los módulos IA y Automatización no están disponibles'; END IF;
  SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') INTO scheduled;
  IF scheduled THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM cron.job WHERE jobname=''ai-internal-automations'' AND active)' INTO scheduled;
  END IF;
  IF p_action IN ('create','edit') THEN
    IF p_action='edit' THEN
      SELECT * INTO a FROM ai_internal_automations WHERE owner_uid=own AND id=p_id FOR UPDATE;
      IF NOT FOUND OR a.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'La automatización cambió'; END IF;
    END IF;
    tz:=p_data->>'timezone'; k:=p_data->>'kind';
    BEGIN d:=(p_data->>'weekday')::integer; h:=(p_data->>'hour')::integer;
      threshold_value:=(p_data->>'threshold')::integer;
    EXCEPTION WHEN others THEN RAISE EXCEPTION 'Horario o umbral inválido'; END;
    IF NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=tz)
      OR k NOT IN ('weekly_sales','low_stock') OR k IS NULL OR d IS NULL OR d NOT BETWEEN 0 AND 6
      OR h IS NULL OR h NOT BETWEEN 0 AND 23 OR threshold_value IS NULL OR threshold_value NOT BETWEEN 1 AND 1000000
      OR length(btrim(coalesce(p_data->>'name',''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Configuración inválida'; END IF;
    IF p_action='create' THEN
      INSERT INTO ai_internal_automations(owner_uid,name,kind,timezone,weekday,hour,threshold)
        VALUES(own,btrim(p_data->>'name'),k,tz,d,h,threshold_value);
    ELSE
      UPDATE ai_internal_automations SET name=btrim(p_data->>'name'),kind=k,timezone=tz,weekday=d,hour=h,
        threshold=threshold_value,active=false,revision=revision+1,last_error=NULL,retry_after=NULL WHERE id=a.id;
      IF a.kind<>k OR a.threshold<>threshold_value THEN
        DELETE FROM ai_internal_stock_state WHERE automation_id=a.id;
      END IF;
    END IF;
  ELSIF p_action IN ('pause','activate','preview','history') THEN
    SELECT * INTO a FROM ai_internal_automations WHERE owner_uid=own AND id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Automatización inválida'; END IF;
    IF p_action='preview' THEN
      RETURN ai_internal_automation_preview(own,a.kind,a.threshold,
        (now() AT TIME ZONE a.timezone)::date-CASE WHEN a.kind='weekly_sales' THEN 1 ELSE 0 END);
    ELSIF p_action='history' THEN
      RETURN coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC) FROM
        (SELECT id,event_key,ai_internal_automation_runs.result,created_at FROM ai_internal_automation_runs
          WHERE owner_uid=own AND automation_id=a.id ORDER BY created_at DESC LIMIT 30) r),'[]');
    END IF;
    IF a.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'La automatización cambió'; END IF;
    IF p_action='activate' AND NOT scheduled THEN RAISE EXCEPTION 'El programador no está disponible'; END IF;
    IF p_action='activate' AND NOT business_module_enabled(own,CASE WHEN a.kind='weekly_sales' THEN 'sales' ELSE 'stock' END)
      THEN RAISE EXCEPTION 'El módulo necesario no está disponible'; END IF;
    UPDATE ai_internal_automations SET active=(p_action='activate'),revision=revision+1,
      retry_after=NULL,last_error=NULL WHERE id=a.id;
  ELSIF p_action<>'list' THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  SELECT jsonb_build_object('scheduler_available',scheduled,'items',coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC),'[]'))
    INTO result FROM ai_internal_automations x WHERE x.owner_uid=own;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_internal_automation_manage(text,uuid,jsonb,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_internal_automation_manage(text,uuid,jsonb,integer) TO authenticated;

CREATE FUNCTION public.ai_internal_automation_tick(p_now timestamptz DEFAULT now()) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a ai_internal_automations%ROWTYPE; local_time timestamp; period text; result jsonb; p record; previous ai_internal_stock_state%ROWTYPE;
  inserted integer:=0; changed integer; ev text;
BEGIN
  FOR a IN SELECT * FROM ai_internal_automations WHERE active AND (retry_after IS NULL OR retry_after<=p_now)
    ORDER BY last_checked NULLS FIRST,created_at LIMIT 25 FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      PERFORM business_require_active(a.owner_uid);
      IF NOT business_module_enabled(a.owner_uid,'ai') OR NOT business_module_enabled(a.owner_uid,'automation')
        THEN RAISE EXCEPTION 'Módulos no disponibles'; END IF;
      local_time:=p_now AT TIME ZONE a.timezone;
      IF a.kind='weekly_sales' THEN
        period:=date_trunc('week',local_time)::date::text;
        IF extract(dow FROM local_time)::integer=a.weekday AND extract(hour FROM local_time)::integer>=a.hour
          AND a.last_period IS DISTINCT FROM period THEN
          result:=ai_internal_automation_preview(a.owner_uid,a.kind,a.threshold,local_time::date-1);
          INSERT INTO ai_internal_automation_runs(owner_uid,automation_id,event_key,result)
            VALUES(a.owner_uid,a.id,'week:'||period,result) ON CONFLICT DO NOTHING;
          GET DIAGNOSTICS changed=ROW_COUNT; inserted:=inserted+changed;
          UPDATE ai_internal_automations SET last_period=period WHERE id=a.id;
        END IF;
      ELSE
        IF NOT business_module_enabled(a.owner_uid,'stock') THEN RAISE EXCEPTION 'Sin acceso a Stock'; END IF;
        FOR p IN SELECT id,name,stock FROM products WHERE user_id=a.owner_uid LOOP
          SELECT * INTO previous FROM ai_internal_stock_state WHERE automation_id=a.id AND product_id=p.id;
          IF NOT FOUND THEN
            INSERT INTO ai_internal_stock_state VALUES(a.id,p.id,p.stock<a.threshold,CASE WHEN p.stock<a.threshold THEN 1 ELSE 0 END);
            IF p.stock<a.threshold THEN
              ev:='stock:'||a.revision::text||':'||p.id::text||':1';
              INSERT INTO ai_internal_automation_runs(owner_uid,automation_id,event_key,result)
                VALUES(a.owner_uid,a.id,ev,jsonb_build_object('producto',p.name,'product_id',p.id,'stock',p.stock)) ON CONFLICT DO NOTHING;
              GET DIAGNOSTICS changed=ROW_COUNT; inserted:=inserted+changed;
            END IF;
          ELSIF previous.below IS DISTINCT FROM (p.stock<a.threshold) THEN
            UPDATE ai_internal_stock_state SET below=(p.stock<a.threshold),
              sequence=sequence+CASE WHEN p.stock<a.threshold THEN 1 ELSE 0 END
              WHERE automation_id=a.id AND product_id=p.id;
            IF p.stock<a.threshold THEN
              ev:='stock:'||a.revision::text||':'||p.id::text||':'||(previous.sequence+1)::text;
              INSERT INTO ai_internal_automation_runs(owner_uid,automation_id,event_key,result)
                VALUES(a.owner_uid,a.id,ev,jsonb_build_object('producto',p.name,'product_id',p.id,'stock',p.stock)) ON CONFLICT DO NOTHING;
              GET DIAGNOSTICS changed=ROW_COUNT; inserted:=inserted+changed;
            END IF;
          END IF;
        END LOOP;
      END IF;
      UPDATE ai_internal_automations SET last_checked=p_now,last_error=NULL,retry_after=NULL WHERE id=a.id;
    EXCEPTION WHEN others THEN
      UPDATE ai_internal_automations SET last_checked=p_now,last_error='No se pudo preparar el resultado',
        retry_after=p_now+interval '15 minutes' WHERE id=a.id;
    END;
  END LOOP;
  RETURN inserted;
END $$;
REVOKE ALL ON FUNCTION ai_internal_automation_tick(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_internal_automation_tick(timestamptz) TO service_role;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    IF EXISTS(SELECT 1 FROM cron.job WHERE jobname='ai-internal-automations') THEN
      PERFORM cron.unschedule((SELECT jobid FROM cron.job WHERE jobname='ai-internal-automations'));
    END IF;
    PERFORM cron.schedule('ai-internal-automations','* * * * *','SELECT public.ai_internal_automation_tick()');
  END IF;
END $$;

-- Apply the platform suspension guard to newly introduced tenant tables.
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_internal_automations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_internal_automation_runs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
COMMIT;
