-- Expiration is approved by the owner for one immutable teaching revision.
BEGIN;
CREATE TABLE public.ai_teaching_expirations (
  owner_uid uuid NOT NULL, version_id uuid NOT NULL, expires_at timestamptz NOT NULL,
  approved_by uuid NOT NULL REFERENCES auth.users(id), approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,version_id),
  FOREIGN KEY(owner_uid,version_id) REFERENCES public.ai_teaching_versions(owner_uid,id) ON DELETE CASCADE
);
CREATE INDEX ai_teaching_expirations_due ON public.ai_teaching_expirations(expires_at,owner_uid);
ALTER TABLE public.ai_teaching_expirations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_teaching_expirations FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,DELETE ON public.ai_teaching_expirations TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_teaching_expirations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

-- Superseding a turn invokes the existing assignment, suggestion and memory
-- invalidation triggers. Retain the version and its approval record for history.
CREATE FUNCTION public.ai_teaching_expire(p_owner uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE n integer;
BEGIN
  IF p_owner IS NULL THEN RETURN 0; END IF;
  IF NOT EXISTS(SELECT 1 FROM ai_teaching_expirations e JOIN omni_agent_training_turns t
    ON (t.owner_uid,t.id)=(e.owner_uid,e.version_id)
    WHERE e.owner_uid=p_owner AND e.expires_at<=now() AND t.status='approved') THEN RETURN 0; END IF;
  -- Reads by a suspended business must not attempt a write. Effective rules
  -- already exclude expired versions, and the service job can persist cleanup.
  IF auth.role()='authenticated' AND public.business_status(p_owner)='suspended' THEN RETURN 0; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,771));
  UPDATE omni_agent_training_turns t SET status='superseded',updated_at=now()
    FROM ai_teaching_expirations e WHERE e.owner_uid=p_owner AND t.owner_uid=e.owner_uid
      AND t.id=e.version_id AND t.status='approved' AND e.expires_at<=now();
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_expire(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_expire(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.ai_teaching_rules(p_owner uuid,p_destination text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(v.content ORDER BY v.created_at,v.id),'[]'::jsonb)
  FROM ai_teaching_assignments a JOIN ai_teaching_versions v
    ON (v.owner_uid,v.teaching_id,v.id)=(a.owner_uid,a.teaching_id,a.version_id)
  WHERE a.owner_uid=p_owner AND a.destination=p_destination AND NOT EXISTS(
    SELECT 1 FROM ai_teaching_expirations e WHERE e.owner_uid=a.owner_uid AND e.version_id=a.version_id
      AND e.expires_at<=now())
$$;

ALTER FUNCTION public.omni_training_manage(text,text,uuid) RENAME TO omni_training_manage_before_expiration;
REVOKE ALL ON FUNCTION public.omni_training_manage_before_expiration(text,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); rows jsonb; result jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM ai_teaching_expire(own);
  rows:=omni_training_manage_before_expiration(p_action,p_text,p_id);
  SELECT coalesce(jsonb_agg(x||jsonb_build_object('expires_at',e.expires_at,
      'status',CASE WHEN e.expires_at<=now() AND x->>'status'='approved' THEN 'superseded' ELSE x->>'status' END) ORDER BY n),'[]')
    INTO result FROM jsonb_array_elements(rows) WITH ORDINALITY a(x,n)
    LEFT JOIN ai_teaching_expirations e ON e.owner_uid=own AND e.version_id=(x->>'id')::uuid;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.omni_training_manage(text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.omni_training_manage(text,text,uuid) TO authenticated;

CREATE FUNCTION public.ai_teaching_approve_until(p_id uuid,p_expires_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); actor uuid:=auth.uid(); current_expiry timestamptz; state text;
BEGIN
  IF own IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_expires_at IS NULL OR p_expires_at<=now() THEN RAISE EXCEPTION 'El vencimiento debe ser futuro'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  PERFORM ai_teaching_expire(own);
  SELECT status INTO state FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Enseñanza inválida'; END IF;
  IF state='approved' THEN
    SELECT expires_at INTO current_expiry FROM ai_teaching_expirations WHERE owner_uid=own AND version_id=p_id;
    IF current_expiry IS DISTINCT FROM p_expires_at THEN RAISE EXCEPTION 'La enseñanza ya fue aprobada'; END IF;
  ELSIF state='proposed' THEN
    PERFORM omni_training_manage_before_expiration('approve',NULL,p_id);
    INSERT INTO ai_teaching_expirations(owner_uid,version_id,expires_at,approved_by)
      VALUES(own,p_id,p_expires_at,actor);
  ELSE RAISE EXCEPTION 'Propuesta inválida'; END IF;
  RETURN omni_training_manage('list',NULL,NULL);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_approve_until(uuid,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_approve_until(uuid,timestamptz) TO authenticated;

-- Clean before creating or validating snapshots. These wrappers preserve the
-- existing authorization and regression checks in the original functions.
ALTER FUNCTION public.ai_teaching_assignment_manage(text,uuid,text,uuid) RENAME TO ai_teaching_assignment_manage_before_expiration;
REVOKE ALL ON FUNCTION public.ai_teaching_assignment_manage_before_expiration(text,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_assignment_manage(p_action text,p_version uuid DEFAULT NULL,
  p_destination text DEFAULT NULL,p_expected uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin');
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM ai_teaching_expire(own);
  RETURN ai_teaching_assignment_manage_before_expiration(p_action,p_version,p_destination,p_expected);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_assignment_manage(text,uuid,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_assignment_manage(text,uuid,text,uuid) TO authenticated;

ALTER FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_manage_before_expiration;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_manage_before_expiration(text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_simulation_manage(p_action text,p_id uuid DEFAULT NULL,
  p_candidate uuid DEFAULT NULL,p_questions jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin');
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM ai_teaching_expire(own);
  RETURN ai_teaching_simulation_manage_before_expiration(p_action,p_id,p_candidate,p_questions);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_simulation_manage(text,uuid,uuid,jsonb) TO authenticated;

ALTER FUNCTION public.ai_teaching_regression_manage(text,uuid,uuid,text) RENAME TO ai_teaching_regression_manage_before_expiration;
REVOKE ALL ON FUNCTION public.ai_teaching_regression_manage_before_expiration(text,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_regression_manage(p_action text,p_candidate uuid,
  p_simulation uuid DEFAULT NULL,p_expected text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin');
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM ai_teaching_expire(own);
  RETURN ai_teaching_regression_manage_before_expiration(p_action,p_candidate,p_simulation,p_expected);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_regression_manage(text,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_regression_manage(text,uuid,uuid,text) TO authenticated;

ALTER FUNCTION public.ai_change_manage(text,uuid,text,jsonb,jsonb,text) RENAME TO ai_change_manage_before_expiration;
REVOKE ALL ON FUNCTION public.ai_change_manage_before_expiration(text,uuid,text,jsonb,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_change_manage(p_action text,p_id uuid DEFAULT NULL,p_kind text DEFAULT NULL,
  p_payload jsonb DEFAULT NULL,p_questions jsonb DEFAULT NULL,p_expected text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin');
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM ai_teaching_expire(own);
  RETURN ai_change_manage_before_expiration(p_action,p_id,p_kind,p_payload,p_questions,p_expected);
END $$;
REVOKE ALL ON FUNCTION public.ai_change_manage(text,uuid,text,jsonb,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_change_manage(text,uuid,text,jsonb,jsonb,text) TO authenticated;

ALTER FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_worker_before_expiration;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_worker_before_expiration(text,uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_simulation_worker(p_action text,p_owner uuid,p_worker uuid,
  p_id uuid DEFAULT NULL,p_result jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  PERFORM ai_teaching_expire(p_owner);
  RETURN ai_teaching_simulation_worker_before_expiration(p_action,p_owner,p_worker,p_id,p_result);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) TO service_role;

ALTER FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RENAME TO omni_suggestion_context_before_expiration;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_before_expiration(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  PERFORM ai_teaching_expire(p_owner);
  RETURN omni_suggestion_context_before_expiration(p_owner,p_worker,p_id,p_payload);
END $$;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;

ALTER FUNCTION public.omni_outbox_claim(uuid,uuid) RENAME TO omni_outbox_claim_before_expiration;
REVOKE ALL ON FUNCTION public.omni_outbox_claim_before_expiration(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_outbox_claim(p_owner uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  PERFORM ai_teaching_expire(p_owner);
  RETURN omni_outbox_claim_before_expiration(p_owner,p_id);
END $$;
REVOKE ALL ON FUNCTION public.omni_outbox_claim(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_outbox_claim(uuid,uuid) TO service_role;

-- A result generated before the deadline cannot become ready after it.
CREATE FUNCTION public.ai_teaching_expiration_suggestion_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.status='ready' AND OLD.status IS DISTINCT FROM NEW.status
    AND EXISTS(SELECT 1 FROM ai_teaching_expirations e
      WHERE e.owner_uid=NEW.owner_uid AND e.expires_at<=now()
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(NEW.sources->'teaching_versions')='array' THEN NEW.sources->'teaching_versions'
          ELSE '[]'::jsonb END) x
          WHERE x->>'version_id'=e.version_id::text)) THEN
    RAISE EXCEPTION 'Una enseñanza utilizada ya venció';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_expiration_suggestion_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER ai_teaching_expiration_suggestion_guard BEFORE UPDATE OF status ON public.omni_suggestions
  FOR EACH ROW EXECUTE FUNCTION public.ai_teaching_expiration_suggestion_guard();

CREATE FUNCTION public.ai_teaching_expire_due() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE owner_id uuid; total integer:=0;
BEGIN
  FOR owner_id IN SELECT DISTINCT e.owner_uid FROM ai_teaching_expirations e
    JOIN omni_agent_training_turns t ON (t.owner_uid,t.id)=(e.owner_uid,e.version_id)
    WHERE e.expires_at<=now() AND t.status='approved' ORDER BY e.owner_uid LIMIT 100
  LOOP total:=total+ai_teaching_expire(owner_id); END LOOP;
  RETURN total;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_expire_due() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_expire_due() TO service_role;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    PERFORM cron.schedule('ai-teaching-expiration','* * * * *','SELECT public.ai_teaching_expire_due()');
  END IF;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
