-- Preview legacy settings without modifying them. Import selected FAQs as
-- proposals only; approval and the existing channel configuration remain separate.
BEGIN;
CREATE TABLE public.ai_legacy_imports (
  owner_uid uuid NOT NULL,
  origin text NOT NULL CHECK (origin='faq'),
  origin_key text NOT NULL,
  source_value jsonb NOT NULL,
  turn_id uuid NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,origin,origin_key),
  FOREIGN KEY(owner_uid,turn_id) REFERENCES public.omni_agent_training_turns(owner_uid,id)
);
ALTER TABLE public.ai_legacy_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_legacy_imports FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.ai_legacy_imports TO service_role;

CREATE FUNCTION public.ai_legacy_import_preview() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); result jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  WITH raw AS (
    SELECT e.value AS item,e.ordinality AS pos,
      md5(e.value::text) AS key,
      btrim(coalesce(e.value->>'question','')) AS question,
      btrim(coalesce(e.value->>'answer','')) AS answer
    FROM omni_settings s CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.agent_faq)='array' THEN s.agent_faq ELSE '[]'::jsonb END
    ) WITH ORDINALITY e(value,ordinality) WHERE s.owner_uid=own
  ), variants AS (
    SELECT lower(regexp_replace(question,'[[:space:]]+',' ','g')) AS normalized,
      count(DISTINCT answer) AS total FROM raw GROUP BY 1
  ), classified AS (
    SELECT r.*,row_number() OVER(PARTITION BY key ORDER BY pos) AS duplicate_number,
      v.total AS variants FROM raw r JOIN variants v
      ON v.normalized=lower(regexp_replace(r.question,'[[:space:]]+',' ','g'))
  ), faq AS (
    SELECT pos,jsonb_build_object('origin','faq','key',key,'question',question,'answer',answer,
      'state',CASE
        WHEN jsonb_typeof(item)<>'object' OR length(question) NOT BETWEEN 2 AND 600
          OR length(answer) NOT BETWEEN 2 AND 600 OR length(question)+length(answer)>1100 THEN 'omitted'
        WHEN EXISTS(SELECT 1 FROM ai_legacy_imports i WHERE i.owner_uid=own AND i.origin='faq'
          AND i.origin_key=classified.key AND i.source_value=classified.item) THEN 'already_imported'
        WHEN duplicate_number>1 THEN 'duplicate'
        WHEN variants>1 THEN 'conflict'
        ELSE 'review' END) AS data FROM classified
  ), entries AS (
    SELECT 1 AS section,pos,data FROM faq
    UNION ALL
    SELECT 2,0,jsonb_build_object('origin','teaching','state',status,'count',count(*))
      FROM omni_agent_training_turns WHERE owner_uid=own GROUP BY status
    UNION ALL
    SELECT 3,0,jsonb_build_object('origin','greeting','state','kept_in_settings','count',1)
      FROM omni_settings WHERE owner_uid=own AND nullif(btrim(agent_greeting),'') IS NOT NULL
    UNION ALL
    SELECT 4,0,jsonb_build_object('origin','fallback','state','kept_in_settings','count',1)
      FROM omni_settings WHERE owner_uid=own AND nullif(btrim(agent_fallback),'') IS NOT NULL
  )
  SELECT coalesce(jsonb_agg(data ORDER BY section,pos),'[]'::jsonb) INTO result FROM entries;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_legacy_import_preview() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_legacy_import_preview() TO authenticated;

CREATE FUNCTION public.ai_legacy_import_apply(p_keys text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); k text; item jsonb; new_id uuid; result jsonb:='[]';
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_keys IS NULL OR cardinality(p_keys) NOT BETWEEN 1 AND 100 OR EXISTS
    (SELECT 1 FROM unnest(p_keys) x WHERE x IS NULL OR x !~ '^[0-9a-f]{32}$')
    THEN RAISE EXCEPTION 'Selección inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  -- Re-read the source under lock, so a changed FAQ cannot be imported from a stale preview.
  PERFORM 1 FROM omni_settings WHERE owner_uid=own FOR UPDATE;
  FOREACH k IN ARRAY (SELECT array_agg(DISTINCT x) FROM unnest(p_keys) x) LOOP
    SELECT value INTO item FROM jsonb_array_elements(ai_legacy_import_preview())
      WHERE value->>'origin'='faq' AND value->>'key'=k LIMIT 1;
    IF item IS NULL OR item->>'state' NOT IN ('review','already_imported') THEN
      RAISE EXCEPTION 'La pregunta cambió o requiere revisión manual';
    END IF;
    IF item->>'state'='already_imported' THEN CONTINUE; END IF;
    INSERT INTO omni_agent_training_turns(owner_uid,instruction,proposal,reply,status)
      VALUES(own,'Importación de respuesta literal para revisión',
        'Solo ante la pregunta «'||(item->>'question')||'», responder literalmente «'||(item->>'answer')||'».',
        'Revisá el alcance y los datos antes de aprobar. La FAQ original sigue en su configuración.',
        'proposed') RETURNING id INTO new_id;
    INSERT INTO ai_legacy_imports(owner_uid,origin,origin_key,source_value,turn_id)
      SELECT own,'faq',k,e.value,new_id FROM omni_settings s
      CROSS JOIN LATERAL jsonb_array_elements(s.agent_faq) e(value)
      WHERE s.owner_uid=own AND md5(e.value::text)=k LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'La pregunta cambió'; END IF;
    result:=result||jsonb_build_array(new_id);
  END LOOP;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_legacy_import_apply(text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_legacy_import_apply(text[]) TO authenticated;

-- Apply the platform suspension guard to newly introduced tenant tables.
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_legacy_imports
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
COMMIT;
