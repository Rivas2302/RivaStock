-- Recover weekly reports after an outage without backfilling unapproved periods.
BEGIN;
ALTER TABLE public.ai_internal_automations ADD COLUMN activated_at timestamptz;
UPDATE public.ai_internal_automations SET activated_at=coalesce(last_checked,created_at) WHERE active;

CREATE FUNCTION public.ai_internal_automation_activation_time() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.active AND NOT OLD.active THEN NEW.activated_at:=clock_timestamp(); END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ai_internal_automation_activation_time() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER ai_internal_automation_activation_time BEFORE UPDATE OF active ON public.ai_internal_automations
  FOR EACH ROW EXECUTE FUNCTION public.ai_internal_automation_activation_time();

CREATE OR REPLACE FUNCTION public.ai_internal_automation_tick(p_now timestamptz DEFAULT now()) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a ai_internal_automations%ROWTYPE; local_time timestamp; period text; result jsonb; p record; previous ai_internal_stock_state%ROWTYPE;
  inserted integer:=0; changed integer; ev text; scheduled_day date; scheduled_at timestamptz; days_since integer;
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
        -- Recover the most recent due occurrence after downtime. Never generate
        -- a report for a period before this activation or an unbounded backlog.
        days_since:=mod(extract(dow FROM local_time)::integer-a.weekday+7,7);
        IF days_since=0 AND extract(hour FROM local_time)::integer<a.hour THEN days_since:=7; END IF;
        scheduled_day:=local_time::date-days_since;
        scheduled_at:=(scheduled_day+make_time(a.hour,0,0)) AT TIME ZONE a.timezone;
        period:=date_trunc('week',scheduled_day::timestamp)::date::text;
        IF p_now>=scheduled_at AND a.activated_at<=scheduled_at AND a.last_period IS DISTINCT FROM period THEN
          result:=ai_internal_automation_preview(a.owner_uid,a.kind,a.threshold,scheduled_day-1);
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
NOTIFY pgrst,'reload schema';
COMMIT;
