BEGIN;
ALTER TABLE public.omni_suggestions ADD CONSTRAINT omni_suggestion_owner_identity UNIQUE(owner_uid,id);
CREATE TABLE public.ai_suggestion_feedback (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  suggestion_id uuid NOT NULL,
  actor_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('correcta','corregir','vencida','derivar','no_responder')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','dismissed','reviewed')),
  topic text NOT NULL DEFAULT 'general' CHECK(topic IN ('general','producto','entrega','pago','garantia','horario')),
  snoozed_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,suggestion_id,actor_uid,reason),
  FOREIGN KEY(owner_uid,suggestion_id) REFERENCES public.omni_suggestions(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE public.ai_suggestion_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_suggestion_feedback FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_suggestion_feedback TO service_role;
CREATE TABLE public.ai_feedback_silences (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK(reason IN ('corregir','vencida','derivar','no_responder')),
  topic text NOT NULL CHECK(topic IN ('general','producto','entrega','pago','garantia','horario')),
  PRIMARY KEY(owner_uid,reason,topic)
);
ALTER TABLE ai_feedback_silences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_feedback_silences FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_feedback_silences TO service_role;

-- Group by a bounded commercial topic without exposing the customer's text.
CREATE FUNCTION public.ai_feedback_topic(p_sources jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT CASE
    WHEN lower(coalesce(p_sources->>'stockQuery','')||' '||coalesce(p_sources->>'documents','')) ~ 'garant[ií]a' THEN 'garantia'
    WHEN lower(coalesce(p_sources->>'stockQuery','')||' '||coalesce(p_sources->>'documents','')) ~ 'env[ií]o|entrega|domicilio' THEN 'entrega'
    WHEN lower(coalesce(p_sources->>'stockQuery','')||' '||coalesce(p_sources->>'documents','')) ~ 'pago|pagar|transferencia' THEN 'pago'
    WHEN lower(coalesce(p_sources->>'stockQuery','')||' '||coalesce(p_sources->>'documents','')) ~ 'horario|abren|cierran' THEN 'horario'
    WHEN nullif(p_sources->>'stockQuery','') IS NOT NULL THEN 'producto'
    ELSE 'general' END
$$;
REVOKE ALL ON FUNCTION ai_feedback_topic(jsonb) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.ai_suggestion_feedback_manage(p_action text,p_suggestion uuid DEFAULT NULL,p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('write'); actor uuid:=auth.uid(); result jsonb; t text; r text;
BEGIN
  IF own IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='record' THEN
    IF p_reason IS NULL OR p_reason NOT IN ('correcta','corregir','vencida','derivar','no_responder')
      THEN RAISE EXCEPTION 'Motivo inválido'; END IF;
    IF NOT EXISTS(SELECT 1 FROM omni_suggestions WHERE owner_uid=own AND id=p_suggestion AND status='ready')
      THEN RAISE EXCEPTION 'Sugerencia inválida'; END IF;
    SELECT ai_feedback_topic(sources) INTO t FROM omni_suggestions WHERE owner_uid=own AND id=p_suggestion;
    INSERT INTO ai_suggestion_feedback(owner_uid,suggestion_id,actor_uid,reason,state,topic)
      VALUES(own,p_suggestion,actor,p_reason,CASE WHEN p_reason='correcta' THEN 'reviewed' ELSE 'pending' END,t)
      ON CONFLICT DO NOTHING;
    RETURN '{"ok":true}'::jsonb;
  END IF;
  IF omni_owner_for('admin') IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='context' THEN
    SELECT jsonb_build_object('answer',answer,'sources',sources) INTO result FROM omni_suggestions
      WHERE owner_uid=own AND id=p_suggestion;
    IF NOT FOUND THEN RAISE EXCEPTION 'Sugerencia inválida'; END IF;
    RETURN result;
  ELSIF p_action='dismiss' THEN
    UPDATE ai_suggestion_feedback SET state='dismissed' WHERE owner_uid=own AND suggestion_id=p_suggestion
      AND state='pending' AND (p_reason IS NULL OR reason=p_reason);
    RETURN '{"ok":true}'::jsonb;
  ELSIF p_action='unsilence' THEN
    IF p_reason IS NULL OR p_reason !~ '^(corregir|vencida|derivar|no_responder):(general|producto|entrega|pago|garantia|horario)$'
      THEN RAISE EXCEPTION 'Grupo inválido'; END IF;
    DELETE FROM ai_feedback_silences WHERE owner_uid=own
      AND reason=split_part(p_reason,':',1) AND topic=split_part(p_reason,':',2);
    RETURN '{"ok":true}'::jsonb;
  ELSIF p_action IN ('snooze','silence') THEN
    SELECT reason,topic INTO r,t FROM ai_suggestion_feedback
      WHERE owner_uid=own AND suggestion_id=p_suggestion AND reason<>'correcta'
        AND (p_reason IS NULL OR reason=p_reason) ORDER BY created_at DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Valoración inválida'; END IF;
    IF p_action='snooze' THEN
      UPDATE ai_suggestion_feedback SET snoozed_until=now()+interval '7 days'
        WHERE owner_uid=own AND reason=r AND topic=t AND state='pending';
    ELSIF p_action='silence' THEN
      INSERT INTO ai_feedback_silences VALUES(own,r,t) ON CONFLICT DO NOTHING;
    END IF;
    RETURN '{"ok":true}'::jsonb;
  ELSIF p_action='silenced' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO result FROM (
      SELECT s.reason,s.topic
      FROM ai_feedback_silences s WHERE s.owner_uid=own) x;
    RETURN result;
  ELSIF p_action='list' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.total DESC),'[]') INTO result FROM (
      SELECT reason,topic,count(*)::int AS total,(array_agg(suggestion_id ORDER BY created_at DESC))[1] AS example_id
      FROM ai_suggestion_feedback f WHERE owner_uid=own AND state='pending'
        AND (snoozed_until IS NULL OR snoozed_until<=now())
        AND NOT EXISTS(SELECT 1 FROM ai_feedback_silences s WHERE s.owner_uid=own AND s.reason=f.reason AND s.topic=f.topic)
      GROUP BY reason,topic
    ) x;
    RETURN result;
  END IF;
  RAISE EXCEPTION 'Acción inválida';
END $$;
REVOKE ALL ON FUNCTION public.ai_suggestion_feedback_manage(text,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_suggestion_feedback_manage(text,uuid,text) TO authenticated;
-- Preserve the selected suggestion identity when the owner submits a correction.
ALTER TABLE public.omni_agent_training_turns ADD COLUMN source_suggestion_id uuid;
ALTER TABLE public.omni_agent_training_turns ADD CONSTRAINT training_source_suggestion_owner
  FOREIGN KEY(owner_uid,source_suggestion_id) REFERENCES public.omni_suggestions(owner_uid,id)
  ON DELETE SET NULL (source_suggestion_id);
CREATE FUNCTION public.ai_training_submit_from_suggestion(p_suggestion uuid,p_text text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin');
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF length(btrim(coalesce(p_text,''))) NOT BETWEEN 2 AND 1200 THEN RAISE EXCEPTION 'Instrucción inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  IF NOT EXISTS(SELECT 1 FROM omni_suggestions WHERE owner_uid=own AND id=p_suggestion)
    THEN RAISE EXCEPTION 'Sugerencia inválida'; END IF;
  IF EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=own AND status IN ('queued','processing'))
    THEN RAISE EXCEPTION 'Ya hay una enseñanza en proceso'; END IF;
  INSERT INTO omni_agent_training_turns(owner_uid,instruction,source_suggestion_id)
    VALUES(own,btrim(p_text),p_suggestion);
  RETURN omni_training_manage('list',NULL,NULL);
END $$;
REVOKE ALL ON FUNCTION public.ai_training_submit_from_suggestion(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_training_submit_from_suggestion(uuid,text) TO authenticated;
NOTIFY pgrst,'reload schema';

-- Apply the platform suspension guard to newly introduced tenant tables.
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_suggestion_feedback
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_feedback_silences
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
COMMIT;
