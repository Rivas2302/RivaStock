-- Conversational training is reviewed per business before it affects customer replies.
BEGIN;
CREATE TABLE public.omni_agent_training_turns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  instruction text NOT NULL CHECK (length(instruction) BETWEEN 2 AND 1200),
  proposal text CHECK (length(proposal) BETWEEN 2 AND 1200),
  reply text CHECK (length(reply) BETWEEN 2 AND 2000),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','proposed','answered','approved','rejected','failed','superseded')),
  replaces_id uuid REFERENCES public.omni_agent_training_turns(id),
  worker_id uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX omni_training_owner_status ON public.omni_agent_training_turns(owner_uid,status,created_at);
ALTER TABLE public.omni_agent_training_turns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_agent_training_turns FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.omni_agent_training_turns TO service_role;

CREATE FUNCTION public.omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); t omni_agent_training_turns%ROWTYPE; result jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action<>'list' THEN PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771)); END IF;
  IF p_action='submit' THEN
    IF length(btrim(coalesce(p_text,''))) NOT BETWEEN 2 AND 1200 THEN RAISE EXCEPTION 'Instrucción inválida'; END IF;
    IF EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=own AND status IN ('queued','processing'))
      THEN RAISE EXCEPTION 'Ya hay una enseñanza en proceso'; END IF;
    IF p_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_id AND status='approved')
      THEN RAISE EXCEPTION 'Enseñanza inválida'; END IF;
    INSERT INTO omni_agent_training_turns(owner_uid,instruction,replaces_id) VALUES(own,btrim(p_text),p_id);
  ELSIF p_action IN ('approve','reject','archive') THEN
    SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Enseñanza inválida'; END IF;
    IF p_action='approve' THEN
      IF t.status <> 'proposed' OR t.proposal IS NULL THEN RAISE EXCEPTION 'Propuesta inválida'; END IF;
      IF t.replaces_id IS NOT NULL THEN
        UPDATE omni_agent_training_turns SET status='superseded',updated_at=now()
          WHERE owner_uid=own AND id=t.replaces_id AND status='approved';
        IF NOT FOUND THEN RAISE EXCEPTION 'La enseñanza a corregir cambió'; END IF;
      ELSIF (SELECT count(*) FROM omni_agent_training_turns WHERE owner_uid=own AND status='approved')>=40 THEN
        RAISE EXCEPTION 'Se alcanzó el límite de 40 enseñanzas';
      END IF;
      UPDATE omni_agent_training_turns SET status='approved',updated_at=now() WHERE id=t.id;
    ELSIF p_action='reject' AND t.status IN ('queued','processing','proposed','failed') THEN
      UPDATE omni_agent_training_turns SET status='rejected',worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=t.id;
    ELSIF p_action='archive' AND t.status='approved' THEN
      UPDATE omni_agent_training_turns SET status='superseded',updated_at=now() WHERE id=t.id;
    ELSE RAISE EXCEPTION 'Estado inválido'; END IF;
  ELSIF p_action <> 'list' THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at,x.id),'[]') INTO result FROM (
    SELECT id,instruction,reply,proposal,status,replaces_id,created_at FROM omni_agent_training_turns
      WHERE owner_uid=own AND (status='approved' OR id IN (
        SELECT id FROM omni_agent_training_turns WHERE owner_uid=own ORDER BY created_at DESC,id DESC LIMIT 60
      ))
  ) x;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.omni_training_manage(text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.omni_training_manage(text,text,uuid) TO authenticated;

CREATE FUNCTION public.omni_training_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_text text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t omni_agent_training_turns%ROWTYPE; hist jsonb; rules jsonb; response jsonb; v_reply text; v_proposal text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF p_action='claim' THEN
    IF NOT pg_try_advisory_xact_lock(hashtextextended(p_owner::text,772)) THEN RETURN NULL; END IF;
    IF EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=p_owner AND status='processing' AND lease_until>now())
      THEN RETURN NULL; END IF;
    SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=p_owner
      AND (status='queued' OR (status='processing' AND lease_until<now()))
      ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE omni_agent_training_turns SET status='processing',worker_id=p_worker,lease_until=now()+interval '10 minutes',updated_at=now() WHERE id=t.id;
    SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.created_at,h.id),'[]') INTO hist FROM (
      SELECT instruction,reply,proposal,created_at,id FROM omni_agent_training_turns WHERE owner_uid=p_owner
        AND id<>t.id AND created_at<=t.created_at AND status IN ('approved','proposed','answered','rejected','superseded')
        ORDER BY created_at DESC,id DESC LIMIT 12
    ) h;
    SELECT coalesce(jsonb_agg(proposal ORDER BY created_at,id),'[]') INTO rules FROM omni_agent_training_turns
      WHERE owner_uid=p_owner AND status='approved';
    RETURN jsonb_build_object('id',t.id,'instruction',t.instruction,'history',hist,'rules',rules,'replacesId',t.replaces_id);
  ELSIF p_action IN ('complete','fail') THEN
    SELECT * INTO t FROM omni_agent_training_turns WHERE id=p_id AND owner_uid=p_owner AND worker_id=p_worker
      AND status='processing' AND lease_until>now() FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_action='complete' AND length(coalesce(p_text,''))<=5000 THEN
      BEGIN response:=p_text::jsonb; EXCEPTION WHEN others THEN response:='{}'::jsonb; END;
      v_reply:=btrim(coalesce(response->>'reply',''));
      v_proposal:=nullif(btrim(coalesce(response->>'proposal','')),'');
    END IF;
    IF length(coalesce(v_reply,'')) BETWEEN 2 AND 2000 AND (v_proposal IS NULL OR length(v_proposal) BETWEEN 2 AND 1200) THEN
      UPDATE omni_agent_training_turns SET reply=v_reply,proposal=v_proposal,
        status=CASE WHEN v_proposal IS NULL THEN 'answered' ELSE 'proposed' END,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=t.id;
    ELSE
      UPDATE omni_agent_training_turns SET status='failed',worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=t.id;
    END IF;
    RETURN '{"ok":true}'::jsonb;
  END IF;
  RAISE EXCEPTION 'Acción inválida';
END $$;
REVOKE ALL ON FUNCTION public.omni_training_worker(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_training_worker(text,uuid,uuid,uuid,text) TO service_role;

CREATE FUNCTION public.omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; v_embedding extensions.vector;
  v_sources jsonb:='[]'; v_products jsonb:='[]'; v_rules jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF NOT EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND suggestions_enabled) THEN RETURN NULL; END IF;
  SELECT * INTO s FROM omni_suggestions WHERE id=p_id AND owner_uid=p_owner AND worker_id=p_worker
    AND status='processing' AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM omni_conversations WHERE id=s.conversation_id AND owner_uid=p_owner;
  IF NOT FOUND OR c.control<>'suggest' OR c.version<>s.version THEN RETURN NULL; END IF;
    IF length(btrim(coalesce(p_payload->>'question',''))) BETWEEN 2 AND 1500 THEN
      q:=btrim(p_payload->>'question');
    END IF;
    IF p_payload->'embedding' IS NOT NULL AND p_payload->'embedding' <> 'null'::jsonb THEN
      IF jsonb_typeof(p_payload->'embedding') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Embedding inválido'; END IF;
      IF jsonb_array_length(p_payload->'embedding') <> 384 OR coalesce(p_payload->>'model','') <> 'Xenova/multilingual-e5-small'
        THEN RAISE EXCEPTION 'Embedding inválido'; END IF;
      v_embedding:=(p_payload->'embedding')::text::extensions.vector;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('title',m.title,'section_path',m.section_path,'content',left(m.content,1200))
      ORDER BY m.score DESC),'[]') INTO v_sources FROM (
      SELECT * FROM knowledge_match_chunks(p_owner,v_embedding,q,5,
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
    SELECT coalesce(jsonb_agg(proposal ORDER BY created_at,id),'[]'::jsonb) INTO v_rules FROM omni_agent_training_turns
      WHERE owner_uid=p_owner AND status='approved';
    RETURN jsonb_build_object('sources',v_sources,'products',v_products,'rules',v_rules);

END $$;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.omni_agent_apply_fast()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text; result jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=NEW.owner_uid AND status='approved') THEN RETURN NEW; END IF;
  -- Codex owns conversational turns, including product selection and delivery intent.
  IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND agent_text_model IN ('codex-luna','codex-sol','codex-astra')) THEN RETURN NEW; END IF;
  IF NEW.status <> 'pending' OR NOT EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=NEW.owner_uid AND auto_reply_enabled AND suggestions_enabled AND agent_full_stock) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM omni_agent_media_workers WHERE owner_uid=NEW.owner_uid AND last_seen_at>now()-interval '3 minutes')
    AND omni_agent_media_list(NEW.owner_uid,NEW.conversation_id)<>'[]'::jsonb THEN RETURN NEW; END IF;
  SELECT left(string_agg(body,E'\n' ORDER BY occurred_at,id),1500) INTO q FROM (
    SELECT m.body,m.occurred_at,m.id FROM omni_messages m WHERE m.conversation_id=NEW.conversation_id
      AND m.direction='incoming' AND m.status<>'deleted' AND m.body IS NOT NULL
      AND m.occurred_at>coalesce((SELECT max(o.occurred_at) FROM omni_messages o WHERE o.conversation_id=NEW.conversation_id AND o.direction='outgoing'),'-infinity'::timestamptz)
      AND m.occurred_at>=(SELECT max(i.occurred_at)-interval '10 minutes' FROM omni_messages i WHERE i.conversation_id=NEW.conversation_id AND i.direction='incoming')
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 5
  ) recent;
  result := omni_agent_stock_page(NEW.owner_uid,q,NEW.conversation_id);
  IF result IS NOT NULL THEN
    UPDATE omni_suggestions SET status='ready',answer=result->>'answer',available_at=now()+interval '1 second',
      sources=jsonb_build_object('documents','[]'::jsonb)|| (result-'answer') WHERE id=NEW.id;
  END IF;
  RETURN NEW;
END $function$;
NOTIFY pgrst,'reload schema';
COMMIT;
