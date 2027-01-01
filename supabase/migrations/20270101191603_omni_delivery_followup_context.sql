-- Resolve an implicit delivery question only against the immediately preceding
-- product selection in the same conversation. Inventory remains the authority.
CREATE FUNCTION public.omni_delivery_followup_product(p_owner uuid,p_conversation uuid,p_question text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE
  q text:=omni_agent_normalize(left(coalesce(p_question,''),1500));
  incoming record; previous_out record; previous_in record;
  subject text; candidates jsonb; repeated record;
BEGIN
  IF q='' OR length(q)>200 OR NOT EXISTS (
    SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock
  ) OR NOT EXISTS (
    SELECT 1 FROM omni_conversations WHERE id=p_conversation AND owner_uid=p_owner
  ) THEN RETURN NULL; END IF;
  -- An explicit new product, address or other topic must go through normal search.
  IF q !~ '\m(retiro|retirar|retirarlo|retirarla|retirarlos|retirarlas|pasar|paso|recoger|envio|envios|enviar|enviarlo|enviarla|enviarme|envian|mandarlo|mandarla|mandan)\M'
    OR EXISTS (SELECT 1 FROM regexp_split_to_table(q,' ') word WHERE word NOT IN
      ('a','al','ahi','aca','ahora','antes','bien','como','de','del','el','en','envio','envios',
       'enviar','enviarlo','enviarla','enviarme','envian','es','hace','hacen','hasta','la','las','lo',
       'los','mandan','mandarlo','mandarla','me','mi','o','para','pasar','paso','poder','podemos',
       'podria','podrian','podes','puede','pueden','puedo','que','recoger','recogida','retirar',
       'retirarlo','retirarla','retirarlos','retirarlas','retiro','si','te','un','una','y','ustedes'))
  THEN RETURN NULL; END IF;
  SELECT m.id,m.occurred_at,omni_agent_normalize(m.body) normalized INTO incoming
    FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation
      AND m.direction='incoming' AND m.status<>'deleted' AND nullif(btrim(m.body),'') IS NOT NULL
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF NOT FOUND OR incoming.normalized IS DISTINCT FROM q OR incoming.occurred_at<now()-interval '24 hours'
    THEN RETURN NULL; END IF;
  SELECT m.id,m.occurred_at,m.body INTO previous_out FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='outgoing'
      AND m.status IN ('sent','delivered','read') AND nullif(btrim(m.body),'') IS NOT NULL
      AND (m.occurred_at,m.id)<(incoming.occurred_at,incoming.id)
      AND m.occurred_at>=incoming.occurred_at-interval '24 hours'
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF NOT FOUND OR length(previous_out.body)>600 THEN RETURN NULL; END IF;
  -- A repeated question after the configured fallback can still refer to
  -- the last useful reply. Never skip an arbitrary outgoing message.
  IF previous_out.body=coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),
    '¿Podés contarme un poco más sobre lo que necesitás?') THEN
    SELECT m.id,m.occurred_at,omni_agent_normalize(m.body) normalized INTO repeated
      FROM omni_messages m WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation
        AND m.direction='incoming' AND m.status<>'deleted' AND nullif(btrim(m.body),'') IS NOT NULL
        AND (m.occurred_at,m.id)<(previous_out.occurred_at,previous_out.id)
      ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
    IF NOT FOUND OR repeated.normalized IS DISTINCT FROM q THEN RETURN NULL; END IF;
    SELECT m.id,m.occurred_at,m.body INTO previous_out FROM omni_messages m
      WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='outgoing'
        AND m.status IN ('sent','delivered','read') AND nullif(btrim(m.body),'') IS NOT NULL
        AND (m.occurred_at,m.id)<(repeated.occurred_at,repeated.id)
        AND m.occurred_at>=incoming.occurred_at-interval '24 hours'
      ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
    IF NOT FOUND OR length(previous_out.body)>600 THEN RETURN NULL; END IF;
  END IF;
  SELECT omni_agent_normalize(m.body) normalized INTO previous_in FROM omni_messages m
    WHERE m.owner_uid=p_owner AND m.conversation_id=p_conversation AND m.direction='incoming'
      AND m.status<>'deleted' AND nullif(btrim(m.body),'') IS NOT NULL
      AND (m.occurred_at,m.id)<(previous_out.occurred_at,previous_out.id)
      AND m.occurred_at>=previous_out.occurred_at-interval '24 hours'
    ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  subject:=regexp_replace(previous_in.normalized,
    '^(hola |buenas )?(me interesa|me interesan|me gustaria|quiero|busco|necesito|tenes|tienen) (la |el |los |las |un |una |unos |unas )?','');
  IF subject=previous_in.normalized OR length(subject)<4 THEN RETURN NULL; END IF;
  SELECT jsonb_agg(jsonb_build_object('id',p.id,'nombre',p.name)) INTO candidates
    FROM (SELECT p.id,p.name FROM products p WHERE p.user_id=p_owner AND NOT coalesce(p.catalog_only,false)
      AND length(omni_agent_normalize(p.name))>=4
      AND position(' '||subject||' ' in ' '||omni_agent_normalize(p.name)||' ')>0
      AND position(' '||omni_agent_normalize(p.name)||' ' in ' '||omni_agent_normalize(previous_out.body)||' ')>0
      ORDER BY p.id LIMIT 2) p;
  IF coalesce(jsonb_array_length(candidates),0)<>1 THEN RETURN NULL; END IF;
  RETURN candidates->0;
END $$;
REVOKE ALL ON FUNCTION public.omni_delivery_followup_product(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_delivery_followup_product(uuid,uuid,text) TO service_role;

ALTER FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb)
  RENAME TO omni_suggestion_context_before_delivery_followup;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_before_delivery_followup(uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE conversation uuid; selected jsonb; result jsonb; matched jsonb; state jsonb; question text; stock_page jsonb;
BEGIN
  SELECT s.conversation_id INTO conversation FROM omni_suggestions s
    WHERE s.id=p_id AND s.owner_uid=p_owner AND s.worker_id=p_worker
      AND s.status='processing' AND s.lease_until>now();
  question:=coalesce(nullif(p_payload->>'original_question',''),p_payload->>'question','');
  IF conversation IS NOT NULL THEN
    selected:=omni_delivery_followup_product(p_owner,conversation,question);
  END IF;
  IF selected IS NULL THEN
    RETURN omni_suggestion_context_before_delivery_followup(p_owner,p_worker,p_id,p_payload);
  END IF;
  -- Preserve the customer's question for policy, skill and delivery checks.
  result:=omni_suggestion_context_before_delivery_followup(p_owner,p_worker,p_id,p_payload);
  IF result IS NULL THEN RETURN NULL; END IF;
  stock_page:=ai_omni_stock_page(p_owner,'quiero ver '||(selected->>'nombre'),conversation);
  SELECT coalesce(jsonb_agg(e.value||jsonb_build_object('category',left(coalesce(p.category,''),100),
    'description',left(coalesce(p.description,''),600)) ORDER BY e.ordinality),'[]'::jsonb) INTO matched
    FROM jsonb_array_elements(coalesce(stock_page->'products','[]'::jsonb)) WITH ORDINALITY e(value,ordinality)
    JOIN products p ON p.user_id=p_owner AND p.id=(e.value->>'id')::uuid
    WHERE p.id::text=selected->>'id' AND p.stock>0 AND NOT coalesce(p.catalog_only,false);
  state:=CASE WHEN jsonb_typeof(result->'task_state')='object' THEN result->'task_state' ELSE '{}'::jsonb END;
  result:=result||jsonb_build_object('products',matched,'task_state',(state-'search_notice')||jsonb_build_object(
    'producto_seleccionado',selected->>'nombre',
    'seguimiento_entrega','El cliente pregunta por retiro o envío de este producto. Usá las políticas aprobadas disponibles. Si faltan datos, pedí solo los necesarios para confirmar las opciones. No confirmes un envío o retiro sin evidencia.'));
  UPDATE omni_suggestions SET sources=coalesce(sources,'{}'::jsonb)||jsonb_build_object('products',matched)
    || CASE WHEN sources ? 'stockQuery' THEN jsonb_build_object('stockQuery',stock_page->>'stockQuery',
      'stockSeen',coalesce((SELECT jsonb_agg(x->>'id') FROM jsonb_array_elements(matched) x),'[]'::jsonb))
      ELSE '{}'::jsonb END
    WHERE id=p_id AND owner_uid=p_owner AND worker_id=p_worker AND status='processing';
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;

-- A failed model turn must not discard a verified product selection.
ALTER FUNCTION public.omni_suggestion_worker(text,uuid,uuid,uuid,jsonb)
  RENAME TO omni_suggestion_worker_before_delivery_followup;
REVOKE ALL ON FUNCTION public.omni_suggestion_worker_before_delivery_followup(text,uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.omni_suggestion_worker(p_action text,p_owner uuid,p_worker uuid,
  p_id uuid DEFAULT NULL,p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE conversation uuid; selected jsonb; result jsonb; question text;
BEGIN
  IF p_action IN ('complete','fail') THEN
    SELECT s.conversation_id INTO conversation FROM omni_suggestions s
      JOIN omni_conversations c ON c.id=s.conversation_id AND c.owner_uid=p_owner
      WHERE s.id=p_id AND s.owner_uid=p_owner AND s.worker_id=p_worker
        AND s.status='processing' AND s.lease_until>now() AND c.control='suggest' AND c.version=s.version;
    IF conversation IS NOT NULL THEN
      question:=ai_omni_pending_question(p_owner,conversation);
      selected:=omni_delivery_followup_product(p_owner,conversation,question);
    END IF;
  END IF;
  result:=omni_suggestion_worker_before_delivery_followup(p_action,p_owner,p_worker,p_id,p_payload);
  IF result IS NOT NULL AND selected IS NOT NULL AND EXISTS (
    SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND auto_reply_enabled
  ) THEN
    UPDATE omni_suggestions s SET answer='Sobre '||(selected->>'nombre')||
      ', ¿de qué localidad sos? Así podemos confirmarte las opciones de retiro o envío.'
      WHERE s.id=p_id AND s.owner_uid=p_owner AND s.status='ready'
        AND s.answer=coalesce((SELECT agent_fallback FROM omni_settings WHERE owner_uid=p_owner),
          '¿Podés contarme un poco más sobre lo que necesitás?');
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.omni_suggestion_worker(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_worker(text,uuid,uuid,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
