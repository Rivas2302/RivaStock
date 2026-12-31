CREATE OR REPLACE FUNCTION public.omni_agent_should_share_images(p_text text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public','pg_temp' AS $function$
DECLARE q text; clause text; decision boolean:=NULL;
BEGIN
  FOREACH clause IN ARRAY regexp_split_to_array(left(coalesce(p_text,''),1500), '[.!?;\n\r]+') LOOP
    q:=public.omni_agent_normalize(clause);
    IF q='' THEN CONTINUE; END IF;
    IF q ~ '\m(foto|fotos|imagen|imagenes)\M' THEN
      IF q ~ '\m(no|sin|evita|evitar)\M.*\m(foto|fotos|imagen|imagenes)\M'
        OR q ~ '\m(te (mando|envio|paso)|adjunto|mi foto|mis fotos)\M' THEN
        decision:=false;
      ELSIF q ~ '^(foto|fotos|imagen|imagenes)( |$)'
        OR q ~ '\m(pasa|pasame|pasas|pasarme|pasarnos|manda|mandame|mandas|mandarme|mandarnos|envia|enviame|envias|enviarme|enviarnos|ver|mostra|mostrame|mostrar|mostrarme|tenes|tienen|quiero|quisiera|necesito|podrias|podrian|podes)\M' THEN
        decision:=true;
      END IF;
    END IF;
  END LOOP;
  IF decision IS NOT NULL THEN RETURN decision; END IF;
  q:=public.omni_agent_normalize(left(coalesce(p_text,''),1500));
  IF q='' OR q ~ '\m(no|sin|evita|evitar)\M.*\m(foto|fotos|imagen|imagenes)\M' THEN RETURN false; END IF;
  IF q ~ '\m(comprar|compra|llevo|reservar|reserva|domicilio|direccion|envio|entrega|pedido|mandar|mandame|enviar|enviame)\M' THEN RETURN false; END IF;
  RETURN q ~ '\m(mostrame|mostrar|mostra|opciones|catalogo|recomendame|mas|otros|otras)\M'
    OR (q ~ '\m(que|cuales)\M' AND q ~ '\m(tenes|tienen|hay|venden)\M') OR q ~ '\mquiero ver\M';
END;
$function$;

CREATE OR REPLACE FUNCTION public.omni_suggestion_context_v2(p_owner uuid, p_worker uuid, p_id uuid, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $function$
DECLARE v_result jsonb; v_question text; v_photos jsonb; v_state jsonb;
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
  RETURN v_result;
END $function$;
