-- Skills are reviewed procedures from an explicitly granted knowledge version.
-- No files, scripts or tool permissions are executed or inherited from a Skill.
BEGIN;
CREATE TABLE public.ai_skill_bindings (
  owner_uid uuid NOT NULL, document_id uuid NOT NULL, version_id uuid NOT NULL, destination text NOT NULL,
  description text NOT NULL CHECK(length(btrim(description)) BETWEEN 2 AND 500),
  conditions text[] NOT NULL CHECK(cardinality(conditions) BETWEEN 1 AND 12),
  revision uuid NOT NULL DEFAULT gen_random_uuid(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,document_id,version_id,destination),
  FOREIGN KEY(owner_uid,document_id,version_id,destination)
    REFERENCES public.ai_document_source_grants(owner_uid,document_id,version_id,destination) ON DELETE CASCADE,
  CHECK(destination IN ('atencion','ventas','marketing','stock','administracion','interno'))
);
ALTER TABLE ai_skill_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_skill_bindings FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_skill_bindings TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_skill_bindings
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION public.ai_skill_manage(p_action text,p_document uuid,p_version uuid DEFAULT NULL,
  p_destination text DEFAULT NULL,p_description text DEFAULT NULL,p_conditions text[] DEFAULT NULL,p_revision uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=knowledge_owner_for('read'); current_revision uuid; body text; result jsonb;
BEGIN
  IF own IS NULL OR knowledge_owner_for('read') IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action NOT IN ('list','save','remove') OR p_action IS NULL THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  IF NOT EXISTS(SELECT 1 FROM knowledge_documents WHERE user_id=own AND id=p_document) THEN RAISE EXCEPTION 'Documento inválido'; END IF;
  IF p_action<>'list' THEN
    IF omni_owner_for('admin') IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,8841));
    SELECT revision INTO current_revision FROM ai_skill_bindings WHERE owner_uid=own AND document_id=p_document
      AND version_id=p_version AND destination=p_destination FOR UPDATE;
    IF current_revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'La Skill cambió. Recargá antes de guardar.'; END IF;
    IF p_action='remove' THEN
      DELETE FROM ai_skill_bindings WHERE owner_uid=own AND document_id=p_document
        AND version_id=p_version AND destination=p_destination;
    ELSE
      SELECT coalesce(nullif(v.content_markdown,''),v.extracted_text) INTO body
        FROM knowledge_document_versions v JOIN knowledge_documents d ON d.user_id=v.user_id AND d.id=v.document_id
        JOIN ai_document_source_grants g ON g.owner_uid=v.user_id AND g.document_id=d.id AND g.version_id=v.id
        WHERE v.user_id=own AND v.document_id=p_document AND v.id=p_version AND g.destination=p_destination
          AND d.status='published' AND d.rag_enabled AND d.index_status='ready'
          AND d.published_version_id=v.id AND d.indexed_version_id=v.id FOR SHARE OF d;
      IF body IS NULL OR length(btrim(body)) NOT BETWEEN 2 AND 12000 THEN
        RAISE EXCEPTION 'Se requiere una versión autorizada, publicada e indexada de hasta 12000 caracteres'; END IF;
      IF length(btrim(coalesce(p_description,''))) NOT BETWEEN 2 AND 500 OR p_conditions IS NULL
        OR cardinality(p_conditions) NOT BETWEEN 1 AND 12 OR EXISTS(
          SELECT 1 FROM unnest(p_conditions) x WHERE x IS NULL OR length(btrim(x)) NOT BETWEEN 2 AND 120)
        THEN RAISE EXCEPTION 'Descripción o condiciones inválidas'; END IF;
      INSERT INTO ai_skill_bindings(owner_uid,document_id,version_id,destination,description,conditions)
        VALUES(own,p_document,p_version,p_destination,btrim(p_description),p_conditions)
      ON CONFLICT(owner_uid,document_id,version_id,destination) DO UPDATE SET description=excluded.description,
        conditions=excluded.conditions,revision=gen_random_uuid(),updated_at=now();
    END IF;
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.destination),'[]') INTO result FROM ai_skill_bindings b
    WHERE owner_uid=own AND document_id=p_document;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_skill_manage(text,uuid,uuid,text,text,text[],uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_skill_manage(text,uuid,uuid,text,text,text[],uuid) TO authenticated;

-- Exact condition matches rank first, then semantic matches on the authorized
-- version's indexed chunks. If embeddings are unavailable, use the same grants.
CREATE FUNCTION public.ai_skill_select(p_owner uuid,p_destination text,p_question text,p_embedding extensions.vector DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
  WITH allowed AS (
    SELECT b.*,d.title,coalesce(nullif(v.content_markdown,''),v.extracted_text) AS steps
    FROM ai_skill_bindings b
    JOIN ai_document_source_grants g ON (g.owner_uid,g.document_id,g.version_id,g.destination)=
      (b.owner_uid,b.document_id,b.version_id,b.destination)
    JOIN knowledge_documents d ON d.user_id=b.owner_uid AND d.id=b.document_id
    JOIN knowledge_document_versions v ON v.user_id=b.owner_uid AND v.document_id=b.document_id AND v.id=b.version_id
    WHERE b.owner_uid=p_owner AND b.destination=p_destination AND d.status='published' AND d.rag_enabled
      AND d.index_status='ready' AND d.published_version_id=b.version_id AND d.indexed_version_id=b.version_id
      AND length(btrim(coalesce(nullif(v.content_markdown,''),v.extracted_text,''))) BETWEEN 2 AND 12000
  ), scored AS (
    SELECT a.*, CASE WHEN EXISTS(SELECT 1 FROM unnest(a.conditions) phrase
      WHERE omni_agent_normalize(phrase)<>'' AND position(' '||omni_agent_normalize(phrase)||' ' in ' '||omni_agent_normalize(left(coalesce(p_question,''),1500))||' ')>0)
      THEN 2.0 ELSE 0.0 END AS exact_score,
      CASE WHEN p_embedding IS NULL THEN 0.0 ELSE coalesce((SELECT max(1-(c.embedding <=> p_embedding))
        FROM knowledge_chunks c WHERE c.user_id=p_owner AND c.document_id=a.document_id AND c.version_id=a.version_id),0.0) END AS semantic_score
    FROM allowed a
  ), selected AS (
    SELECT * FROM scored WHERE exact_score>0 OR semantic_score>=0.80
    ORDER BY exact_score DESC,semantic_score DESC,document_id LIMIT 3
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('document_id',document_id,'version_id',version_id,
    'revision',revision,'title',title,'description',description,'steps',steps)
    ORDER BY exact_score DESC,semantic_score DESC,document_id),'[]'::jsonb) FROM selected
$$;
REVOKE ALL ON FUNCTION ai_skill_select(uuid,text,text,extensions.vector) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_skill_select(uuid,text,text,extensions.vector) TO service_role;

ALTER FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RENAME TO omni_suggestion_context_before_skills;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_before_skills(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE result jsonb; skills jsonb; embedding extensions.vector;
BEGIN
  IF coalesce(p_payload->>'unified_protocol','')<>'2' AND EXISTS(
    SELECT 1 FROM ai_skill_bindings WHERE owner_uid=p_owner AND destination='atencion')
    THEN RAISE EXCEPTION 'Actualizá el Bridge para usar Skills'; END IF;
  result:=omni_suggestion_context_before_skills(p_owner,p_worker,p_id,
    jsonb_set(p_payload,'{unified_protocol}','1'::jsonb));
  IF result IS NULL OR NOT EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN RETURN result; END IF;
  IF jsonb_typeof(p_payload->'embedding')='array' AND jsonb_array_length(p_payload->'embedding')=384 THEN
    embedding:=(p_payload->'embedding')::text::extensions.vector;
  END IF;
  skills:=ai_skill_select(p_owner,'atencion',p_payload->>'question',embedding);
  UPDATE omni_suggestions SET sources=sources||jsonb_build_object('skills',coalesce((
    SELECT jsonb_agg(x- 'steps' - 'description') FROM jsonb_array_elements(skills) x),'[]'::jsonb))
    WHERE owner_uid=p_owner AND id=p_id;
  RETURN result||jsonb_build_object('skills',skills);
END $$;
REVOKE ALL ON FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;

-- Internal agents explicitly authorize discovery and reading as separate capabilities.
INSERT INTO ai_agent_capabilities VALUES
 ('skills_buscar','Buscar Skills autorizadas','knowledge','read'),
 ('skill_leer','Leer pasos de una Skill autorizada','knowledge','read');
CREATE FUNCTION public.ai_agent_skill_read(p_owner uuid,p_worker uuid,p_job_id uuid,p_tool text,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE agent jsonb; embedding extensions.vector; found_skills jsonb; skill jsonb; offset_n integer; doc uuid; ver uuid; rev uuid;
BEGIN
  IF p_tool NOT IN ('skills_buscar','skill_leer') THEN RAISE EXCEPTION 'Herramienta inválida'; END IF;
  agent:=ai_agent_job_guard('tool',p_owner,p_worker,p_job_id,p_tool);
  IF coalesce((agent->>'restricted')::boolean,false) IS NOT TRUE OR NOT business_module_enabled(p_owner,'knowledge')
    THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_tool='skills_buscar' THEN
    IF jsonb_typeof(p_args->'consulta') IS DISTINCT FROM 'string'
      OR length(btrim(p_args->>'consulta')) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'Consulta inválida'; END IF;
    IF p_args ? '__embedding' THEN
      IF jsonb_typeof(p_args->'__embedding') IS DISTINCT FROM 'array' OR jsonb_array_length(p_args->'__embedding')<>384
        THEN RAISE EXCEPTION 'Vector inválido'; END IF;
      embedding:=(p_args->'__embedding')::text::extensions.vector;
    END IF;
    found_skills:=ai_skill_select(p_owner,agent->>'destination',p_args->>'consulta',embedding);
    RETURN jsonb_build_object('skills',coalesce((SELECT jsonb_agg(x-'steps') FROM jsonb_array_elements(found_skills) x),'[]'));
  END IF;
  BEGIN
    doc:=(p_args->>'document_id')::uuid; ver:=(p_args->>'version_id')::uuid; rev:=(p_args->>'revision')::uuid;
    offset_n:=coalesce((p_args->>'offset')::integer,0);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'Parámetros inválidos'; END;
  IF doc IS NULL OR ver IS NULL OR rev IS NULL OR offset_n NOT BETWEEN 0 AND 11999 THEN RAISE EXCEPTION 'Parámetros inválidos'; END IF;
  SELECT jsonb_build_object('title',d.title,'steps',coalesce(nullif(v.content_markdown,''),v.extracted_text)) INTO skill
    FROM ai_skill_bindings b JOIN ai_document_source_grants g ON
      (g.owner_uid,g.document_id,g.version_id,g.destination)=(b.owner_uid,b.document_id,b.version_id,b.destination)
    JOIN knowledge_documents d ON d.user_id=b.owner_uid AND d.id=b.document_id
    JOIN knowledge_document_versions v ON v.user_id=b.owner_uid AND v.document_id=b.document_id AND v.id=b.version_id
    WHERE b.owner_uid=p_owner AND b.document_id=doc AND b.version_id=ver AND b.revision=rev
      AND b.destination=agent->>'destination' AND d.status='published' AND d.rag_enabled AND d.index_status='ready'
      AND d.published_version_id=ver AND d.indexed_version_id=ver;
  IF skill IS NULL OR length(skill->>'steps') NOT BETWEEN 2 AND 12000 OR offset_n>=length(skill->>'steps')
    THEN RAISE EXCEPTION 'Skill no disponible'; END IF;
  RETURN jsonb_build_object('title',skill->>'title','steps',substring(skill->>'steps' FROM offset_n+1 FOR 1200),
    'next_offset',CASE WHEN offset_n+1200<length(skill->>'steps') THEN offset_n+1200 ELSE NULL END,
    'revision',rev,'version_id',ver);
END $$;
REVOKE ALL ON FUNCTION ai_agent_skill_read(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_agent_skill_read(uuid,uuid,uuid,text,jsonb) TO service_role;

CREATE FUNCTION public.ai_skill_invalidate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid;
BEGIN
  IF TG_OP='DELETE' THEN own:=OLD.owner_uid; ELSE own:=NEW.owner_uid; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,8841));
  DELETE FROM ai_conversation_compactions WHERE owner_uid=own;
  DELETE FROM ai_agent_job_snapshots WHERE owner_uid=own;
  UPDATE ai_teaching_simulations SET status='cancelled',worker_id=NULL,lease_until=NULL,updated_at=now()
    WHERE owner_uid=own AND status IN ('queued','processing');
  UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
    WHERE owner_uid=own AND status IN ('pending','processing','ready');
  UPDATE omni_outbox SET status='cancelled',error_code='skill_changed'
    WHERE owner_uid=own AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_skill_invalidate AFTER INSERT OR UPDATE OR DELETE ON ai_skill_bindings
  FOR EACH ROW EXECUTE FUNCTION ai_skill_invalidate();
-- Simulations use the same authorized procedures for each test question. A
-- changed Skill cancels in-flight tests rather than comparing different versions.
ALTER TABLE ai_teaching_simulations ADD COLUMN skill_snapshot jsonb NOT NULL DEFAULT '[]';
CREATE FUNCTION public.ai_simulation_skill_snapshot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
BEGIN
  SELECT coalesce(jsonb_agg(ai_skill_select(NEW.owner_uid,'atencion',q#>>'{}',NULL) ORDER BY n),'[]')
    INTO NEW.skill_snapshot FROM jsonb_array_elements(NEW.questions) WITH ORDINALITY x(q,n);
  RETURN NEW;
END $$;
CREATE TRIGGER ai_simulation_skill_snapshot BEFORE INSERT ON ai_teaching_simulations
  FOR EACH ROW EXECUTE FUNCTION ai_simulation_skill_snapshot();
ALTER FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_worker_before_skills;
REVOKE ALL ON FUNCTION ai_teaching_simulation_worker_before_skills(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_simulation_worker(p_action text,p_owner uuid,p_worker uuid,
  p_id uuid DEFAULT NULL,p_result jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; skills jsonb;
BEGIN
  result:=ai_teaching_simulation_worker_before_skills(p_action,p_owner,p_worker,p_id,p_result);
  IF p_action='claim' AND result IS NOT NULL THEN
    SELECT skill_snapshot INTO skills FROM ai_teaching_simulations
      WHERE owner_uid=p_owner AND id=(result->>'id')::uuid AND worker_id=p_worker;
    RETURN result||jsonb_build_object('skills_by_turn',coalesce(skills,'[]'));
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_simulation_skill_snapshot(),ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) TO service_role;
REVOKE ALL ON FUNCTION ai_skill_invalidate() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
