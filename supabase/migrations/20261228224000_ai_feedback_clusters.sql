-- Group feedback by similarity within the same business and reason. No customer
-- text is copied into the cluster index. Older entries remain individually reviewable.
BEGIN;
CREATE TABLE ai_feedback_evidence (
  owner_uid uuid NOT NULL,
  suggestion_id uuid NOT NULL,
  fingerprint text,
  embedding extensions.vector(384),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,suggestion_id),
  FOREIGN KEY(owner_uid,suggestion_id) REFERENCES omni_suggestions(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE ai_feedback_evidence ENABLE ROW LEVEL SECURITY;
CREATE INDEX ai_feedback_evidence_expiry ON ai_feedback_evidence(created_at);
REVOKE ALL ON ai_feedback_evidence FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_feedback_evidence TO service_role;
ALTER TABLE ai_suggestion_feedback ADD COLUMN cluster_id uuid;
CREATE INDEX ai_feedback_cluster_lookup ON ai_suggestion_feedback(owner_uid,reason,topic,cluster_id);
CREATE TABLE ai_feedback_cluster_silences (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  cluster_id uuid NOT NULL,
  reason text NOT NULL,
  topic text NOT NULL,
  PRIMARY KEY(owner_uid,cluster_id,reason)
);
ALTER TABLE ai_feedback_cluster_silences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_feedback_cluster_silences FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_feedback_cluster_silences TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_feedback_cluster_silences
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');

ALTER FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RENAME TO omni_suggestion_context_before_feedback;
REVOKE ALL ON FUNCTION omni_suggestion_context_before_feedback(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE result jsonb; src jsonb; fp text; vec extensions.vector(384); q text;
BEGIN
  result:=omni_suggestion_context_before_feedback(p_owner,p_worker,p_id,p_payload);
  IF result IS NULL OR coalesce(p_payload->>'unified_protocol','')<>'1' THEN RETURN result; END IF;
  SELECT sources INTO src FROM omni_suggestions WHERE owner_uid=p_owner AND id=p_id
    AND worker_id=p_worker AND status='processing';
  IF NOT FOUND THEN RETURN result; END IF;
  q:=nullif(omni_agent_normalize(coalesce(nullif(src->>'stockQuery',''),left(p_payload->>'question',1500),'')),'');
  IF q IS NOT NULL THEN fp:=md5(p_owner::text||':'||q);
  END IF;
  IF jsonb_typeof(p_payload->'embedding')='array' AND jsonb_array_length(p_payload->'embedding')=384
    AND p_payload->>'model'='Xenova/multilingual-e5-small' THEN
    vec:=(p_payload->'embedding')::text::extensions.vector;
  END IF;
  IF fp IS NOT NULL OR vec IS NOT NULL THEN
    INSERT INTO ai_feedback_evidence(owner_uid,suggestion_id,fingerprint,embedding) VALUES(p_owner,p_id,fp,vec)
      ON CONFLICT(owner_uid,suggestion_id) DO UPDATE SET fingerprint=EXCLUDED.fingerprint,
        embedding=EXCLUDED.embedding,created_at=now();
  END IF;
  DELETE FROM ai_feedback_evidence WHERE owner_uid=p_owner AND created_at<now()-interval '30 days';
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;

CREATE FUNCTION ai_feedback_assign_cluster() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,extensions,pg_temp AS $$
DECLARE e ai_feedback_evidence%ROWTYPE;
BEGIN
  IF NEW.reason='correcta' OR NEW.cluster_id IS NOT NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.owner_uid::text||':'||NEW.reason,883));
  SELECT * INTO e FROM ai_feedback_evidence WHERE owner_uid=NEW.owner_uid AND suggestion_id=NEW.suggestion_id;
  IF FOUND THEN
    SELECT coalesce(f.cluster_id,f.suggestion_id) INTO NEW.cluster_id
      FROM ai_suggestion_feedback f JOIN ai_feedback_evidence other
        ON (other.owner_uid,other.suggestion_id)=(f.owner_uid,f.suggestion_id)
      WHERE f.owner_uid=NEW.owner_uid AND f.reason=NEW.reason AND f.topic=NEW.topic
        AND other.created_at>now()-interval '30 days'
        AND ((e.fingerprint IS NOT NULL AND e.fingerprint=other.fingerprint)
          OR (e.embedding IS NOT NULL AND other.embedding IS NOT NULL
            AND 1-(e.embedding <=> other.embedding)>=0.82))
      ORDER BY CASE WHEN e.fingerprint IS NOT NULL AND e.fingerprint=other.fingerprint THEN 0 ELSE 1 END,
        CASE WHEN e.embedding IS NOT NULL AND other.embedding IS NOT NULL THEN e.embedding <=> other.embedding END NULLS LAST,
        f.created_at DESC LIMIT 1;
  END IF;
  NEW.cluster_id:=coalesce(NEW.cluster_id,gen_random_uuid());
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ai_feedback_assign_cluster() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER ai_feedback_assign_cluster BEFORE INSERT ON ai_suggestion_feedback
  FOR EACH ROW EXECUTE FUNCTION ai_feedback_assign_cluster();

CREATE FUNCTION ai_feedback_clusters_manage(p_action text,p_id uuid DEFAULT NULL,p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); result jsonb; cid uuid; topic_name text;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action='list' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.total DESC),'[]') INTO result FROM (
      SELECT coalesce(f.cluster_id,f.suggestion_id) cluster_id,f.reason,f.topic,count(DISTINCT f.suggestion_id)::int total,
        (array_agg(f.suggestion_id ORDER BY f.created_at DESC))[1] example_id
      FROM ai_suggestion_feedback f WHERE f.owner_uid=own AND f.state='pending'
        AND (f.snoozed_until IS NULL OR f.snoozed_until<=now())
        AND NOT EXISTS(SELECT 1 FROM ai_feedback_cluster_silences s WHERE s.owner_uid=own
          AND s.cluster_id=coalesce(f.cluster_id,f.suggestion_id) AND s.reason=f.reason)
        AND NOT EXISTS(SELECT 1 FROM ai_feedback_silences s WHERE s.owner_uid=own AND s.reason=f.reason AND s.topic=f.topic)
      GROUP BY coalesce(f.cluster_id,f.suggestion_id),f.reason,f.topic
    ) g;
  ELSIF p_action='silenced' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(s)),'[]') INTO result FROM (
      SELECT cluster_id,reason,topic FROM ai_feedback_cluster_silences WHERE owner_uid=own
      UNION ALL SELECT NULL::uuid,reason,topic FROM ai_feedback_silences WHERE owner_uid=own
    ) s;
  ELSIF p_action='unsilence' THEN
    DELETE FROM ai_feedback_cluster_silences WHERE owner_uid=own AND cluster_id=p_id AND reason=p_reason;
    RETURN '{"ok":true}';
  ELSIF p_action IN ('snooze','silence','dismiss') THEN
    SELECT coalesce(cluster_id,suggestion_id),topic INTO cid,topic_name FROM ai_suggestion_feedback
      WHERE owner_uid=own AND suggestion_id=p_id AND reason=p_reason AND state='pending' LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Grupo inválido'; END IF;
    IF p_action='silence' THEN
      INSERT INTO ai_feedback_cluster_silences VALUES(own,cid,p_reason,topic_name) ON CONFLICT DO NOTHING;
    ELSIF p_action='snooze' THEN
      UPDATE ai_suggestion_feedback SET snoozed_until=now()+interval '7 days' WHERE owner_uid=own AND reason=p_reason
        AND coalesce(cluster_id,suggestion_id)=cid AND state='pending';
    ELSE
      UPDATE ai_suggestion_feedback SET state='dismissed' WHERE owner_uid=own AND suggestion_id=p_id AND reason=p_reason AND state='pending';
    END IF;
    RETURN '{"ok":true}';
  ELSE RAISE EXCEPTION 'Acción inválida'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_feedback_clusters_manage(text,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_feedback_clusters_manage(text,uuid,text) TO authenticated;
CREATE FUNCTION ai_feedback_evidence_cleanup() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=public,pg_temp AS $$
DECLARE n integer;
BEGIN
  DELETE FROM ai_feedback_evidence WHERE (owner_uid,suggestion_id) IN (
    SELECT owner_uid,suggestion_id FROM ai_feedback_evidence
    WHERE created_at<now()-interval '30 days' ORDER BY created_at LIMIT 1000 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION ai_feedback_evidence_cleanup() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_feedback_evidence_cleanup() TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
