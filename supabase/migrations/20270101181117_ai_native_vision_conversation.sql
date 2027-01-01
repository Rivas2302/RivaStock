-- Native image training uses the existing private bucket and lease/cleanup machinery.
BEGIN;
ALTER TABLE public.ai_teaching_media_jobs DROP CONSTRAINT ai_teaching_media_jobs_kind_check;
ALTER TABLE public.ai_teaching_media_jobs ADD CONSTRAINT ai_teaching_media_jobs_kind_check CHECK(kind IN ('audio','video','image'));
ALTER TABLE public.ai_teaching_media_jobs DROP CONSTRAINT ai_teaching_media_jobs_status_check;
ALTER TABLE public.ai_teaching_media_jobs ADD CONSTRAINT ai_teaching_media_jobs_status_check
 CHECK(status IN ('uploading','queued','processing','ready','failed','cancelled','attached'));
ALTER TABLE public.ai_teaching_media_jobs ADD CONSTRAINT ai_teaching_media_image_state CHECK(
 (kind='image' AND status IN ('uploading','attached','ready','failed','cancelled')) OR (kind<>'image' AND status<>'attached'));
ALTER TABLE public.omni_agent_training_turns ADD COLUMN image_job_id uuid;
ALTER TABLE public.ai_bridge_devices ADD COLUMN training_vision_seen_at timestamptz;
UPDATE storage.buckets SET allowed_mime_types=ARRAY(
 SELECT DISTINCT mime FROM unnest(allowed_mime_types||ARRAY['image/png','image/jpeg','image/webp']) AS mime
) WHERE id='ai-teaching-media';
CREATE FUNCTION public.ai_training_image_create() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); j ai_teaching_media_jobs%ROWTYPE;
BEGIN
 IF own IS NULL OR auth.uid() IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
 PERFORM business_require_active(own);
 IF NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'Módulo no disponible'; END IF;
 IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE user_id=own AND revoked_at IS NULL
   AND training_vision_seen_at>now()-interval '3 minutes') THEN RAISE EXCEPTION 'Conectá el Bridge 2.4.35 o posterior para analizar imágenes.'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(own::text,928));
 IF (SELECT count(*) FROM ai_teaching_media_jobs WHERE owner_uid=own AND status IN ('uploading','queued','processing','attached'))>=3
 OR (SELECT count(*) FROM ai_teaching_media_jobs WHERE owner_uid=own AND created_at>now()-interval '1 hour')>=20
 THEN RAISE EXCEPTION 'Límite de archivos alcanzado'; END IF;
 INSERT INTO ai_teaching_media_jobs(owner_uid,kind) VALUES(own,'image') RETURNING * INTO j;
 RETURN jsonb_build_object('id',j.id,'path',ai_teaching_media_path(own,j.id));
END $$;
REVOKE ALL ON FUNCTION public.ai_training_image_create() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_training_image_create() TO authenticated;

CREATE FUNCTION public.ai_training_image_submit(p_image uuid,p_text text,p_replace uuid DEFAULT NULL,p_source uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); j ai_teaching_media_jobs%ROWTYPE; bytes bigint; mime text; t uuid;
BEGIN
 IF own IS NULL OR auth.uid() IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
 PERFORM business_require_active(own);
 IF NOT business_module_enabled(own,'ai') THEN RAISE EXCEPTION 'Módulo no disponible'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
 SELECT * INTO j FROM ai_teaching_media_jobs WHERE id=p_image AND owner_uid=own AND kind='image'
 AND status='uploading' AND created_at>now()-interval '1 hour' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Imagen inválida o vencida'; END IF;
 SELECT (metadata->>'size')::bigint,metadata->>'mimetype' INTO bytes,mime FROM storage.objects
 WHERE bucket_id='ai-teaching-media' AND name=ai_teaching_media_path(own,j.id)
 AND coalesce(metadata->>'size','') ~ '^[0-9]{1,9}$';
 IF bytes IS NULL OR bytes NOT BETWEEN 1 AND 10485760 OR mime IS NULL OR mime NOT IN ('image/png','image/jpeg','image/webp')
 THEN RAISE EXCEPTION 'Imagen inválida'; END IF;
 IF p_source IS NOT NULL AND p_replace IS NULL THEN
   PERFORM ai_training_submit_from_suggestion(p_source,p_text);
 ELSE
   PERFORM omni_training_manage('submit',p_text,p_replace);
 END IF;
 SELECT id INTO t FROM omni_agent_training_turns WHERE owner_uid=own AND status='queued' FOR UPDATE;
 IF t IS NULL THEN RAISE EXCEPTION 'Turno no disponible'; END IF;
 UPDATE omni_agent_training_turns SET image_job_id=j.id WHERE id=t;
 UPDATE ai_teaching_media_jobs SET status='attached',updated_at=now() WHERE id=j.id;
 RETURN omni_training_manage('list',NULL,NULL);
END $$;
REVOKE ALL ON FUNCTION public.ai_training_image_submit(uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_training_image_submit(uuid,text,uuid,uuid) TO authenticated;

-- Preserve a visual attachment marker in chat history without exposing a path or URL.
ALTER FUNCTION public.omni_training_manage(text,text,uuid) RENAME TO omni_training_manage_before_vision;
REVOKE ALL ON FUNCTION public.omni_training_manage_before_vision(text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); rows jsonb; result jsonb;
BEGIN
 IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
 rows:=omni_training_manage_before_vision(p_action,p_text,p_id);
 SELECT coalesce(jsonb_agg(v||jsonb_build_object('image_attached',t.image_job_id IS NOT NULL) ORDER BY n),'[]')
 INTO result FROM jsonb_array_elements(rows) WITH ORDINALITY AS a(v,n)
 JOIN omni_agent_training_turns t ON t.owner_uid=own AND t.id=(v->>'id')::uuid;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.omni_training_manage(text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_training_manage(text,text,uuid) TO authenticated;

-- Old Bridge versions must never claim an image and silently answer without it.
ALTER FUNCTION public.omni_training_worker(text,uuid,uuid,uuid,text) RENAME TO omni_training_worker_before_vision;
REVOKE ALL ON FUNCTION public.omni_training_worker_before_vision(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_training_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_text text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_action='claim' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,771));
   IF EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=p_owner AND image_job_id IS NOT NULL
     AND (status='queued' OR (status='processing' AND lease_until<now()))) THEN RETURN NULL; END IF;
 END IF;
 RETURN omni_training_worker_before_vision(p_action,p_owner,p_worker,p_id,p_text);
END $$;
REVOKE ALL ON FUNCTION public.omni_training_worker(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_training_worker(text,uuid,uuid,uuid,text) TO service_role;

CREATE FUNCTION public.ai_training_vision_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_text text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; job uuid; turn_id uuid; j ai_teaching_media_jobs%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
 THEN RAISE EXCEPTION 'Worker inválido'; END IF;
 IF p_action='claim' THEN
   UPDATE ai_bridge_devices SET training_vision_seen_at=now() WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL
     AND (training_vision_seen_at IS NULL OR training_vision_seen_at<now()-interval '60 seconds');
   PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,771));
   result:=omni_training_worker_before_vision(p_action,p_owner,p_worker,p_id,p_text);
   IF result IS NULL THEN RETURN NULL; END IF;
   turn_id:=(result->>'id')::uuid;
   SELECT image_job_id INTO job FROM omni_agent_training_turns WHERE owner_uid=p_owner AND id=turn_id;
   IF job IS NULL THEN RETURN result; END IF;
   SELECT * INTO j FROM ai_teaching_media_jobs WHERE owner_uid=p_owner AND id=job AND kind='image'
     AND status='attached' AND created_at>now()-interval '1 hour';
   IF NOT FOUND THEN
     PERFORM omni_training_worker_before_vision('fail',p_owner,p_worker,turn_id,NULL);
     RETURN NULL;
   END IF;
   RETURN result||jsonb_build_object('image_path',ai_teaching_media_path(p_owner,job));
 ELSIF p_action IN ('complete','fail') THEN
   SELECT image_job_id INTO job FROM omni_agent_training_turns WHERE owner_uid=p_owner AND id=p_id
     AND status='processing' AND worker_id=p_worker AND lease_until>now() FOR UPDATE;
   result:=omni_training_worker_before_vision(p_action,p_owner,p_worker,p_id,p_text);
   IF job IS NOT NULL AND result IS NOT NULL THEN
     UPDATE ai_teaching_media_jobs SET status=CASE WHEN p_action='complete' THEN 'ready' ELSE 'failed' END,updated_at=now()
     WHERE owner_uid=p_owner AND id=job AND status='attached';
   END IF;
   RETURN result;
 END IF;
 RAISE EXCEPTION 'Acción inválida';
END $$;
REVOKE ALL ON FUNCTION public.ai_training_vision_worker(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_training_vision_worker(text,uuid,uuid,uuid,text) TO service_role;

ALTER FUNCTION public.ai_teaching_media_cleanup(uuid[]) RENAME TO ai_teaching_media_cleanup_before_vision;
REVOKE ALL ON FUNCTION public.ai_teaching_media_cleanup_before_vision(uuid[]) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_teaching_media_cleanup(p_ids uuid[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_ids IS NULL THEN
   UPDATE omni_agent_training_turns t SET status='failed',worker_id=NULL,lease_until=NULL,updated_at=now()
   FROM ai_teaching_media_jobs j WHERE t.owner_uid=j.owner_uid AND t.image_job_id=j.id
     AND j.kind='image' AND j.status='attached' AND j.created_at<now()-interval '1 hour'
     AND (t.status='queued' OR (t.status='processing' AND t.lease_until<now()));
   UPDATE ai_teaching_media_jobs j SET status='cancelled',updated_at=now()
     WHERE j.kind='image' AND j.status='attached' AND j.created_at<now()-interval '1 hour'
     AND NOT EXISTS(SELECT 1 FROM omni_agent_training_turns t WHERE t.owner_uid=j.owner_uid AND t.image_job_id=j.id
       AND t.status='processing' AND t.lease_until>now());
 END IF;
 RETURN ai_teaching_media_cleanup_before_vision(p_ids);
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_media_cleanup(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_media_cleanup(uuid[]) TO service_role;

-- Keep the most recent pending fragments in chronological order, with a hard
-- budget. Never let a long first message hide the newest message.
CREATE FUNCTION public.ai_omni_pending_question(p_owner uuid,p_conversation uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT right(string_agg(body,E'\n' ORDER BY occurred_at,id),6000) FROM (
   SELECT left(m.body,3000) AS body,m.occurred_at,m.id FROM omni_messages m
   WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='incoming'
     AND m.status<>'deleted' AND nullif(btrim(m.body),'') IS NOT NULL
     AND m.occurred_at>coalesce((SELECT max(o.occurred_at) FROM omni_messages o
       WHERE o.owner_uid=p_owner AND o.conversation_id=p_conversation AND o.direction='outgoing' AND o.status<>'deleted'),'-infinity'::timestamptz)
     AND m.occurred_at>=(SELECT max(i.occurred_at)-interval '10 minutes' FROM omni_messages i
       WHERE i.owner_uid=p_owner AND i.conversation_id=p_conversation AND i.direction='incoming' AND i.status<>'deleted')
   ORDER BY m.occurred_at DESC,m.id DESC LIMIT 20
 ) recent
$$;
REVOKE ALL ON FUNCTION public.ai_omni_pending_question(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_pending_question(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.omni_agent_chat_history(p_owner uuid,p_conversation uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN direction='incoming' THEN 'customer' ELSE 'assistant' END,
    'text',left(body,900)) ORDER BY occurred_at,id),'[]'::jsonb)
  FROM (
    SELECT m.id,m.direction,m.body,m.occurred_at FROM omni_messages m
    JOIN omni_conversations c ON c.id=m.conversation_id AND c.owner_uid=p_owner
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.status<>'deleted'
      AND m.direction IN ('incoming','outgoing') AND nullif(btrim(m.body),'') IS NOT NULL
      AND m.occurred_at <= (SELECT max(o.occurred_at) FROM omni_messages o
        WHERE o.owner_uid=p_owner AND o.conversation_id=p_conversation AND o.direction='outgoing' AND o.status<>'deleted')
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 36
  ) recent
$$;

CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text, p_owner uuid, p_worker uuid, p_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; media jsonb := '[]'; v_sources jsonb := '[]'; v_products jsonb := '[]'; v_live_availability jsonb; v_stock_answer text; v_delivery jsonb; v_answer text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ai_bridge_devices WHERE id = p_worker AND user_id = p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND suggestions_enabled) THEN RETURN NULL; END IF;
  IF p_action='claim_v2' AND NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_multimedia_enabled) THEN
    UPDATE omni_agent_media_workers SET last_seen_at='-infinity' WHERE worker_id=p_worker;
    p_action:='claim';
  END IF;
  IF p_action IN ('claim','claim_v2') THEN
    IF p_action='claim_v2' THEN
      INSERT INTO omni_agent_media_workers(worker_id,owner_uid,last_seen_at) VALUES(p_worker,p_owner,now())
      ON CONFLICT(worker_id) DO UPDATE SET last_seen_at=excluded.last_seen_at
        WHERE omni_agent_media_workers.last_seen_at<now()-interval '60 seconds';
    END IF;
    SELECT s1.* INTO s FROM omni_suggestions s1 JOIN omni_conversations c1 ON c1.id = s1.conversation_id
      WHERE s1.owner_uid = p_owner AND c1.control = 'suggest' AND c1.version = s1.version
        AND (p_action='claim_v2' OR NOT EXISTS (
          SELECT 1 FROM omni_agent_media_workers WHERE owner_uid=p_owner AND last_seen_at>now()-interval '3 minutes'
        ) OR omni_agent_media_list(p_owner,s1.conversation_id)='[]'::jsonb)
        AND s1.available_at <= now() AND (s1.status = 'pending' OR (s1.status = 'processing' AND s1.lease_until < now()))
      ORDER BY s1.available_at FOR UPDATE OF s1 SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE omni_suggestions SET status = 'processing', worker_id = p_worker, lease_until = now() + CASE WHEN p_action='claim_v2' THEN interval '10 minutes' ELSE interval '3 minutes' END WHERE id = s.id;
  ELSE
    SELECT * INTO s FROM omni_suggestions WHERE id = p_id AND owner_uid = p_owner
      AND worker_id = p_worker AND status = 'processing' AND lease_until > now() FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  SELECT * INTO c FROM omni_conversations WHERE id = s.conversation_id AND owner_uid = p_owner;
  IF c.control <> 'suggest' OR c.version <> s.version THEN
    UPDATE omni_suggestions SET status = 'invalid', lease_until = NULL, worker_id = NULL WHERE id = s.id;
    RETURN NULL;
  END IF;
  q:=public.ai_omni_pending_question(p_owner,c.id);
  IF p_action IN ('claim','claim_v2') THEN
    IF p_action='claim_v2' THEN media:=omni_agent_media_list(p_owner,c.id); END IF;
    IF (q IS NULL OR btrim(q) = '') AND jsonb_array_length(media)=0 THEN
      IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
        UPDATE omni_suggestions SET status = 'ready', answer = coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),'¿Podés contarme un poco más sobre lo que necesitás?'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
      ELSE
        UPDATE omni_suggestions SET status = 'failed', lease_until = NULL, worker_id = NULL WHERE id = s.id;
      END IF;
      RETURN NULL;
    END IF;
    -- Verified availability-only requests do not need model inference. Use the
    -- same scoped suggestion/outbox path, without prices, quantities or bookings.
    IF length(q)<=1500 AND jsonb_array_length(media)=0 AND omni_agent_media_list(p_owner,c.id)='[]'::jsonb
      AND omni_agent_normalize(q) ~ '\m(disponible|disponibles|disponibilidad|stock|hay|queda|quedan|tenes|tienen)\M'
      AND EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN
      v_live_availability:=public.ai_omni_selected_availability(p_owner,c.id,q);
      IF v_live_availability IS NOT NULL AND public.ai_omni_availability_only(q,v_live_availability->>'producto') THEN
        v_stock_answer:=CASE WHEN v_live_availability->>'disponibilidad'='Disponible'
          THEN '¡Sí! Tenemos disponibilidad de '||left(v_live_availability->>'producto',140)||'.'
          ELSE 'Por el momento no tenemos disponibilidad inmediata de '||left(v_live_availability->>'producto',140)||'.' END;
        UPDATE omni_suggestions SET status='ready',answer=v_stock_answer,lease_until=NULL,worker_id=NULL,
          sources=jsonb_build_object('products','[]'::jsonb,'documents','[]'::jsonb,'live_availability',v_live_availability)
          WHERE id=s.id AND owner_uid=p_owner AND worker_id=p_worker;
        RETURN NULL;
      END IF;
    END IF;
    RETURN jsonb_build_object('id',s.id,'question',coalesce(q,''),'media',media,'history',omni_agent_chat_history(p_owner,c.id),'model',coalesce((SELECT agent_text_model FROM omni_settings WHERE owner_uid=p_owner),'codex-luna'));
  ELSIF p_action = 'context' THEN
    IF length(btrim(coalesce(p_payload->>'question',''))) BETWEEN 2 AND 1500 THEN
      q:=btrim(p_payload->>'question');
    END IF;
    IF jsonb_typeof(p_payload->'embedding') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_payload->'embedding') <> 384
      OR coalesce(p_payload->>'model','') <> 'Xenova/multilingual-e5-small' THEN RAISE EXCEPTION 'Embedding inválido'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('title',m.title,'section_path',m.section_path,'content',left(m.content,1200))
      ORDER BY m.score DESC),'[]') INTO v_sources FROM (
      SELECT * FROM knowledge_match_chunks(p_owner,(p_payload->'embedding')::text::extensions.vector,q,5,
        '{"catalog_bot":true}'::jsonb,p_payload->>'model') x
      WHERE x.text_rank > 0 OR coalesce(x.similarity,0) >= 0.35 ORDER BY x.score DESC LIMIT 3
    ) m;
    IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock) THEN
      v_products:=omni_agent_stock_context(p_owner,q);
    ELSE
    SELECT coalesce(jsonb_agg(v.data),'[]') INTO v_products FROM (
      SELECT jsonb_build_object('name',left(p.name,140),'category',left(coalesce(p.category,''),100),
        'description',left(coalesce(p.description,''),600), 'availability',CASE WHEN p.stock > 0 THEN 'in_stock' ELSE 'out_of_stock' END,
        'price',CASE WHEN cfg.show_prices THEN greatest(p.sale_price,0) END,
        'imageUrl',CASE WHEN p.image_url ~ '^https://' AND length(p.image_url) <= 1000 THEN p.image_url END) data
      FROM catalog_config cfg JOIN products p ON p.user_id = cfg.user_id
      WHERE cfg.user_id = p_owner AND cfg.enabled AND p.show_in_catalog AND NOT p.catalog_only
        AND (cfg.show_out_of_stock OR p.stock > 0)
        AND EXISTS (SELECT 1 FROM regexp_split_to_table(lower(public.kb_unaccent(p.name)), '[^[:alnum:]]+') term
          WHERE length(term) >= 4 AND position(term in lower(public.kb_unaccent(q))) > 0)
      ORDER BY
        CASE WHEN cfg.show_prices AND q ~* '(barat[oa]s?|econ[oó]mic[oa]s?|menor precio|menos caro|menos cara)' THEN
          CASE WHEN p.stock > 0 THEN 0 ELSE 1 END END ASC NULLS LAST,
        CASE WHEN cfg.show_prices AND q ~* '(barat[oa]s?|econ[oó]mic[oa]s?|menor precio|menos caro|menos cara)'
          THEN p.sale_price END ASC NULLS LAST,
        p.name LIMIT 5
    ) v;
    END IF;
    UPDATE omni_suggestions SET sources = jsonb_build_object('documents',v_sources,'products',v_products)::jsonb,
      lease_until = now() + interval '20 minutes' WHERE id = s.id;
    RETURN jsonb_build_object('sources',v_sources,'products',v_products);
  ELSIF p_action IN ('complete','fail') THEN
    -- If generation failed on a pure local delivery query, answer with the
    -- approved live rate, not a misleading generic clarification.
    IF p_action='fail' AND length(q)<=1500 THEN
      v_delivery:=public.ai_omni_verified_local_delivery(p_owner,c.id,q);
      IF v_delivery IS NOT NULL THEN
        UPDATE omni_suggestions SET status='ready',answer=v_delivery->>'answer',lease_until=NULL,worker_id=NULL
          WHERE id=s.id AND owner_uid=p_owner AND worker_id=p_worker;
        RETURN jsonb_build_object('ok',true);
      END IF;
    END IF;
    IF p_action='complete' AND strpos(coalesce(p_payload->>'answer',''),'TARIFA_ENVIO_LOCAL_VERIFICADA')>0 THEN
      v_delivery:=public.ai_omni_verified_local_delivery(p_owner,c.id,q);
      v_answer:=btrim(p_payload->>'answer');
      IF v_delivery IS NULL OR v_answer !~ '(^|\n)TARIFA_ENVIO_LOCAL_VERIFICADA(\n|$)'
        OR (length(v_answer)-length(replace(v_answer,'TARIFA_ENVIO_LOCAL_VERIFICADA','')))<>length('TARIFA_ENVIO_LOCAL_VERIFICADA') THEN
        p_action:='fail';
      ELSE
        p_payload:=jsonb_set(p_payload,'{answer}',to_jsonb(replace(v_answer,'TARIFA_ENVIO_LOCAL_VERIFICADA',v_delivery->>'answer')));
      END IF;
    END IF;
    IF p_action = 'complete' AND length(btrim(coalesce(p_payload->>'answer',''))) BETWEEN 2 AND 1000
      AND jsonb_typeof(s.sources) = 'object'
      AND (jsonb_array_length(s.sources->'documents') > 0 OR jsonb_array_length(s.sources->'products') > 0
        OR EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_text_model IN ('codex-luna','codex-sol','codex-astra'))) THEN
      UPDATE omni_suggestions SET status = 'ready', answer = btrim(p_payload->>'answer'), lease_until = NULL, worker_id = NULL WHERE id = s.id;
    ELSIF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid = p_owner AND auto_reply_enabled AND suggestions_enabled) THEN
      UPDATE omni_suggestions SET status = 'ready',
        answer = CASE WHEN lower(btrim(coalesce(q,''))) ~ '^[¡¿ ]*(hola|buenas|buen dia|buen día|buenos dias|buenos días|buenas tardes|buenas noches)[!?.¡¿ ]*$'
          THEN coalesce((SELECT agent_greeting FROM omni_settings WHERE owner_uid=p_owner),'¡Hola! ¿En qué te puedo ayudar?')
          ELSE coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),'¿Podés contarme un poco más sobre lo que necesitás?') END,
        lease_until = NULL, worker_id = NULL WHERE id = s.id;
    ELSE
      UPDATE omni_suggestions SET status = 'failed', answer = NULL, lease_until = NULL, worker_id = NULL WHERE id = s.id;
    END IF;
    RETURN jsonb_build_object('ok',true);
  END IF;
  RAISE EXCEPTION 'Acción inválida';
END;
$function$
;

NOTIFY pgrst,'reload schema';
COMMIT;
