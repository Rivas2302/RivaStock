-- Position-based compaction. Legacy workers keep their existing memory contract.
BEGIN;
CREATE TABLE public.ai_conversation_compactions (
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 1200),
  through_at timestamptz NOT NULL,
  through_id uuid NOT NULL,
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,conversation_id),
  FOREIGN KEY(owner_uid,conversation_id) REFERENCES public.omni_conversations(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE public.ai_conversation_compactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_conversation_compactions FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_conversation_compactions TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_conversation_compactions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE INDEX ai_compaction_message_position ON public.omni_messages(owner_uid,conversation_id,occurred_at,id)
  WHERE status IN ('received','sent','delivered','read') AND nullif(btrim(body),'') IS NOT NULL;

-- A single bounded batch before the last twelve messages. The token binds the
-- previous generation and exact persisted text, so a stale result cannot advance the cursor.
CREATE FUNCTION public.ai_compaction_snapshot(p_owner uuid,p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m ai_conversation_compactions%ROWTYPE; cutoff_at timestamptz; cutoff_id uuid;
  batch jsonb; last_at timestamptz; last_id uuid; token text;
BEGIN
  SELECT * INTO m FROM ai_conversation_compactions WHERE owner_uid=p_owner AND conversation_id=p_conversation;
  SELECT occurred_at,id INTO cutoff_at,cutoff_id FROM omni_messages
    WHERE owner_uid=p_owner AND conversation_id=p_conversation AND status IN ('received','sent','delivered','read')
      AND nullif(btrim(body),'') IS NOT NULL ORDER BY occurred_at DESC,id DESC OFFSET 11 LIMIT 1;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',q.id,'at',q.occurred_at,
    'role',CASE WHEN q.direction='incoming' THEN 'customer' ELSE 'assistant' END,'text',left(q.body,700))
    ORDER BY q.occurred_at,q.id),'[]'::jsonb) INTO batch FROM (
      SELECT id,occurred_at,direction,body FROM omni_messages
      WHERE owner_uid=p_owner AND conversation_id=p_conversation AND status IN ('received','sent','delivered','read')
        AND nullif(btrim(body),'') IS NOT NULL AND (occurred_at,id)<(cutoff_at,cutoff_id)
        AND (m.through_id IS NULL OR (occurred_at,id)>(m.through_at,m.through_id))
      ORDER BY occurred_at,id LIMIT 32
    ) q;
  IF jsonb_array_length(batch)>=12 THEN
    last_at:=(batch->-1->>'at')::timestamptz; last_id:=(batch->-1->>'id')::uuid;
    token:=md5(coalesce(m.generation::text,'initial')||':'||batch::text);
  ELSE batch:='[]'::jsonb; END IF;
  RETURN jsonb_build_object('summary',coalesce(m.summary,''),'batch',batch,'token',token,
    'throughAt',last_at,'throughId',last_id);
END $$;
REVOKE ALL ON FUNCTION public.ai_compaction_snapshot(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.ai_conversation_compact(p_action text,p_owner uuid,p_worker uuid,p_suggestion uuid,
  p_token text DEFAULT NULL,p_summary text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; snap jsonb;
BEGIN
  IF p_action NOT IN ('read','write') OR NOT EXISTS(SELECT 1 FROM ai_bridge_devices
    WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL) THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT * INTO s FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_suggestion;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM omni_conversations WHERE owner_uid=p_owner AND id=s.conversation_id;
  IF NOT FOUND OR c.control<>'suggest' OR c.version<s.version THEN RETURN NULL; END IF;
  IF p_action='write' THEN
    -- Serialize writes with source revocations and message edits/late arrivals.
    PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,8841));
    PERFORM pg_advisory_xact_lock(hashtextextended(c.id::text,8842));
  END IF;
  snap:=ai_compaction_snapshot(p_owner,c.id);
  IF p_action='read' THEN RETURN snap; END IF;
  IF p_token IS NULL OR p_token IS DISTINCT FROM snap->>'token'
    OR length(btrim(coalesce(p_summary,''))) NOT BETWEEN 1 AND 1200 THEN
    RETURN jsonb_build_object('stored',false);
  END IF;
  INSERT INTO ai_conversation_compactions(owner_uid,conversation_id,summary,through_at,through_id)
    VALUES(p_owner,c.id,btrim(p_summary),(snap->>'throughAt')::timestamptz,(snap->>'throughId')::uuid)
  ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET summary=excluded.summary,through_at=excluded.through_at,
    through_id=excluded.through_id,generation=gen_random_uuid(),updated_at=now();
  RETURN jsonb_build_object('stored',true);
END $$;
REVOKE ALL ON FUNCTION public.ai_conversation_compact(text,uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_conversation_compact(text,uuid,uuid,uuid,text,text) TO service_role;

-- Rebuild if an already compacted message changes, disappears, or arrives late.
CREATE FUNCTION public.ai_compaction_message_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid; conv uuid;
BEGIN
  IF TG_OP='UPDATE' AND (OLD.body,OLD.direction,OLD.occurred_at,
      OLD.status IN ('received','sent','delivered','read')) IS NOT DISTINCT FROM
      (NEW.body,NEW.direction,NEW.occurred_at,NEW.status IN ('received','sent','delivered','read')) THEN RETURN NEW; END IF;
  IF TG_OP='DELETE' THEN own:=OLD.owner_uid; conv:=OLD.conversation_id;
  ELSE own:=NEW.owner_uid; conv:=NEW.conversation_id; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(conv::text,8842));
  IF TG_OP='INSERT' THEN
    DELETE FROM ai_conversation_compactions WHERE owner_uid=own AND conversation_id=conv
      AND (NEW.occurred_at,NEW.id)<=(through_at,through_id);
  ELSIF TG_OP='DELETE' THEN
    DELETE FROM ai_conversation_compactions WHERE owner_uid=own AND conversation_id=conv
      AND (OLD.occurred_at,OLD.id)<=(through_at,through_id);
  ELSE
    DELETE FROM ai_conversation_compactions WHERE owner_uid=own AND conversation_id=conv
      AND ((OLD.occurred_at,OLD.id)<=(through_at,through_id) OR (NEW.occurred_at,NEW.id)<=(through_at,through_id));
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_compaction_message_changed BEFORE INSERT OR UPDATE OF body,direction,occurred_at,status OR DELETE
  ON public.omni_messages FOR EACH ROW EXECUTE FUNCTION public.ai_compaction_message_changed();

CREATE FUNCTION public.ai_compaction_source_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid;
BEGIN
  IF TG_OP='DELETE' THEN own:=OLD.owner_uid; ELSE own:=NEW.owner_uid; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,8841));
  DELETE FROM ai_conversation_compactions WHERE owner_uid=own;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_compaction_source_changed AFTER DELETE ON public.ai_document_source_grants
  FOR EACH ROW EXECUTE FUNCTION public.ai_compaction_source_changed();
CREATE TRIGGER ai_compaction_teaching_changed AFTER UPDATE OR DELETE ON public.ai_teaching_assignments
  FOR EACH ROW EXECUTE FUNCTION public.ai_compaction_source_changed();
REVOKE ALL ON FUNCTION public.ai_compaction_message_changed(),public.ai_compaction_source_changed() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
