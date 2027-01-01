-- Manage approved teachings through reviewed revisions and explicit expiration settings.
BEGIN;

CREATE FUNCTION public.ai_teaching_management(
  p_action text, p_version uuid, p_expected_content text DEFAULT NULL,
  p_content text DEFAULT NULL, p_expected_expiry timestamptz DEFAULT NULL,
  p_expiry timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  own uuid:=omni_owner_for('admin');
  actor uuid:=auth.uid();
  t omni_agent_training_turns%ROWTYPE;
  expiry timestamptz;
  draft uuid;
BEGIN
  IF own IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF public.business_status(own)='suspended' THEN RAISE EXCEPTION 'Cuenta suspendida'; END IF;
  IF p_action NOT IN ('draft','expiry') OR p_action IS NULL THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  PERFORM ai_teaching_expire(own);
  SELECT * INTO t FROM omni_agent_training_turns
    WHERE owner_uid=own AND id=p_version AND status='approved' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La enseñanza ya no está vigente'; END IF;
  IF p_action='draft' THEN
    IF t.proposal IS DISTINCT FROM p_expected_content THEN
      RAISE EXCEPTION 'La enseñanza cambió. Recargá antes de editar.';
    END IF;
    IF length(btrim(coalesce(p_content,''))) NOT BETWEEN 2 AND 1200
      OR btrim(p_content)=t.proposal THEN RAISE EXCEPTION 'Ingresá un texto diferente de 2 a 1200 caracteres'; END IF;
    IF EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=own AND replaces_id=t.id
      AND status IN ('queued','processing','proposed')) THEN
      RAISE EXCEPTION 'Ya hay una corrección pendiente para esta enseñanza';
    END IF;
    -- The existing simulator and approval checks govern activation of this revision.
    INSERT INTO omni_agent_training_turns(owner_uid,instruction,proposal,reply,status,replaces_id)
      VALUES(own,'Edición manual de enseñanza',btrim(p_content),'Revisá y probá la corrección antes de aprobarla.','proposed',t.id)
      RETURNING id INTO draft;
    RETURN jsonb_build_object('id',draft);
  END IF;

  SELECT expires_at INTO expiry FROM ai_teaching_expirations WHERE owner_uid=own AND version_id=t.id;
  IF expiry IS DISTINCT FROM p_expected_expiry THEN
    RAISE EXCEPTION 'El vencimiento cambió. Recargá antes de editar.';
  END IF;
  IF p_expiry IS NOT NULL AND p_expiry<=now() THEN RAISE EXCEPTION 'El vencimiento debe ser futuro'; END IF;
  IF expiry IS DISTINCT FROM p_expiry THEN
    IF p_expiry IS NULL THEN
      DELETE FROM ai_teaching_expirations WHERE owner_uid=own AND version_id=t.id;
    ELSE
      INSERT INTO ai_teaching_expirations(owner_uid,version_id,expires_at,approved_by,approved_at)
        VALUES(own,t.id,p_expiry,actor,now())
        ON CONFLICT(owner_uid,version_id) DO UPDATE SET expires_at=EXCLUDED.expires_at,
          approved_by=EXCLUDED.approved_by,approved_at=EXCLUDED.approved_at;
    END IF;
    IF EXISTS(SELECT 1 FROM ai_teaching_assignments
      WHERE owner_uid=own AND version_id=t.id AND destination='atencion') THEN
      UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
        WHERE owner_uid=own AND status IN ('pending','processing','ready');
      UPDATE omni_outbox SET status='cancelled',error_code='teaching_expiry_changed'
        WHERE owner_uid=own AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
    END IF;
  END IF;
  RETURN jsonb_build_object('expires_at',p_expiry);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_management(text,uuid,text,text,timestamptz,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ai_teaching_management(text,uuid,text,text,timestamptz,timestamptz) TO authenticated;

-- Replacing a version keeps its current deadline unless the reviewer chooses another.
-- This runs after ai_teaching_sync_turn has created the approved version.
CREATE FUNCTION public.ai_teaching_inherit_expiry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE previous ai_teaching_expirations%ROWTYPE;
BEGIN
  IF NEW.status='approved' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.replaces_id IS NOT NULL THEN
    SELECT * INTO previous FROM ai_teaching_expirations WHERE owner_uid=NEW.owner_uid AND version_id=NEW.replaces_id;
    IF FOUND THEN
      IF previous.expires_at<=now() THEN RAISE EXCEPTION 'La enseñanza anterior ya venció'; END IF;
      INSERT INTO ai_teaching_expirations(owner_uid,version_id,expires_at,approved_by)
        VALUES(NEW.owner_uid,NEW.id,previous.expires_at,coalesce(auth.uid(),previous.approved_by))
        ON CONFLICT(owner_uid,version_id) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_inherit_expiry() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_ai_teaching_inherit_expiry AFTER UPDATE OF status ON public.omni_agent_training_turns
  FOR EACH ROW EXECUTE FUNCTION public.ai_teaching_inherit_expiry();

-- An approved proposal can already have an inherited deadline.
CREATE OR REPLACE FUNCTION public.ai_teaching_approve_until(p_id uuid,p_expires_at timestamptz) RETURNS jsonb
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
      VALUES(own,p_id,p_expires_at,actor)
      ON CONFLICT(owner_uid,version_id) DO UPDATE SET expires_at=EXCLUDED.expires_at,
        approved_by=EXCLUDED.approved_by,approved_at=now();
  ELSE RAISE EXCEPTION 'Propuesta inválida'; END IF;
  RETURN omni_training_manage('list',NULL,NULL);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_approve_until(uuid,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_approve_until(uuid,timestamptz) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
