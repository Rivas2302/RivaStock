-- Fresh availability for an unambiguous product named by the customer.
-- Keep policy/retirement questions on the normal knowledge path.
CREATE FUNCTION public.ai_omni_selected_availability(p_owner uuid,p_conversation uuid,p_question text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public','pg_temp' AS $function$
DECLARE q text:=omni_agent_normalize(left(coalesce(p_question,''),1500)); messages text[]; focus text; last_out text; matches jsonb; latest_in timestamptz;
  pickup_pattern constant text:='\m(retirar|retirarlo|retirarla|retirarlos|retirarlas|retiro|buscarlo|buscarla|buscar|pasar|paso|recoger|recogida)\M';
BEGIN
  IF q='' OR NOT EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock)
    OR NOT EXISTS(SELECT 1 FROM omni_conversations WHERE owner_uid=p_owner AND id=p_conversation) THEN RETURN NULL; END IF;
  SELECT array_agg(omni_agent_normalize(body) ORDER BY occurred_at DESC,id DESC),max(occurred_at) INTO messages,latest_in FROM (
    SELECT body,occurred_at,id FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
      AND direction='incoming' AND status<>'deleted' AND body IS NOT NULL AND occurred_at>now()-interval '15 minutes'
      ORDER BY occurred_at DESC,id DESC LIMIT 3
  ) m;
  IF messages[1] IS DISTINCT FROM q THEN RETURN NULL; END IF;
  focus:=q;
  -- On pickup follow-ups, only use the immediately preceding explicit selection.
  IF q ~ pickup_pattern THEN
    focus:=concat_ws(' ',q,messages[2]);
  ELSIF messages[2] ~ pickup_pattern AND q ~ '^[a-z]+( [a-z]+){0,4}$' THEN
    SELECT omni_agent_normalize(body) INTO last_out FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=p_conversation
      AND direction='outgoing' AND status<>'deleted' AND body IS NOT NULL AND occurred_at>now()-interval '15 minutes' AND occurred_at<latest_in
      ORDER BY occurred_at DESC,id DESC LIMIT 1;
    IF last_out ~ '\m(localidad|ciudad|zona|donde estas|de donde sos)\M' THEN
      focus:=coalesce(messages[3],q);
    END IF;
  END IF;
  -- All matching names participate in the ambiguity check, including unavailable products.
  -- Never guess a variant, infer a quantity, expose internal IDs, or invent pickup details.
  SELECT jsonb_agg(jsonb_build_object('producto',name,'disponibilidad',
    CASE WHEN stock>0 THEN 'Disponible' ELSE 'Sin disponibilidad inmediata' END)) INTO matches FROM (
    SELECT p.name,p.stock FROM products p
    CROSS JOIN LATERAL (SELECT omni_agent_normalize(p.name) as normalized) n
    WHERE p.user_id=p_owner AND NOT coalesce(p.catalog_only,false) AND length(n.normalized)>=4
      AND (position(' '||n.normalized||' ' in ' '||focus||' ')>0 AND
        (n.normalized LIKE '% %' OR n.normalized=focus))
    ORDER BY p.id LIMIT 2
  ) matched;
  IF coalesce(jsonb_array_length(matches),0)<>1 THEN RETURN NULL; END IF;
  RETURN matches->0;
END $function$;
REVOKE ALL ON FUNCTION public.ai_omni_selected_availability(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_selected_availability(uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.omni_suggestion_context_v2(p_owner uuid, p_worker uuid, p_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_result jsonb; v_question text; v_photos jsonb; v_state jsonb; v_focus jsonb; v_conversation uuid;
BEGIN
  v_result:=omni_suggestion_context_before_budget_notice(p_owner,p_worker,p_id,p_payload);
  v_question:=coalesce(nullif(p_payload->>'original_question',''),p_payload->>'question','');
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'task_state')='object'
    AND lower(v_question) ~ '(hasta|presupuesto de|presupuesto|menos de|m[aá]ximo) *[$]? *[0-9]' THEN
    v_result:=jsonb_set(v_result,'{task_state}',(v_result->'task_state')-'search_notice',false);
  END IF;
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'products')='array'
    AND public.omni_agent_should_share_images(v_question)
    AND EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_share_images AND agent_full_stock) THEN
    SELECT coalesce(jsonb_agg(e->>'name'),'[]'::jsonb) INTO v_photos
    FROM jsonb_array_elements(v_result->'products') e
    WHERE CASE WHEN (e->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND jsonb_typeof(e->'price')='number'
      THEN public.omni_agent_photo(p_owner,(e->>'id')::uuid,(e->>'price')::numeric) IS NOT NULL ELSE false END;
    IF jsonb_array_length(v_photos)>0 THEN
      v_state:=CASE WHEN jsonb_typeof(v_result->'task_state')='object' THEN v_result->'task_state' ELSE '{}'::jsonb END;
      v_result:=jsonb_set(v_result,'{task_state}',v_state||jsonb_build_object(
        'foto_catalogo_disponible',v_photos,
        'entrega_fotos','Hay fotos verificadas para estas opciones. No digas que no hay fotos. Ante un pedido de fotos y precios, respondé con las opciones pertinentes y sus referencias de catálogo; el sistema evalúa y adjunta las fotos por separado. No afirmes que ya fueron enviadas.'),true);
    END IF;
  END IF;
  IF v_result IS NOT NULL AND jsonb_typeof(v_result->'products')='array'
    AND jsonb_array_length(v_result->'products')=0
    AND EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN
    SELECT conversation_id INTO v_conversation FROM omni_suggestions WHERE id=p_id AND owner_uid=p_owner
      AND worker_id=p_worker AND status='processing' AND lease_until>now();
    IF v_conversation IS NOT NULL THEN
      v_focus:=public.ai_omni_selected_availability(p_owner,v_conversation,v_question);
      IF v_focus IS NOT NULL THEN
        v_state:=CASE WHEN jsonb_typeof(v_result->'task_state')='object' THEN v_result->'task_state' ELSE '{}'::jsonb END;
        v_result:=jsonb_set(v_result,'{task_state}',v_state||jsonb_build_object(
          'disponibilidad_actual_verificada',v_focus,
          'uso_disponibilidad','Dato del inventario consultado en este turno: usalo al responder por la disponibilidad del producto seleccionado. No es una reserva ni confirma horarios, dirección, modalidad de retiro o pedidos.'),true);
      END IF;
    END IF;
  END IF;
  RETURN v_result;
END $function$
;
