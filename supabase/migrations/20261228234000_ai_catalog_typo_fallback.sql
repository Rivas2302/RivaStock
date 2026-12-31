-- Correct one unambiguous alphabetic catalog word only after the exact search fails.
BEGIN;
CREATE FUNCTION public.ai_catalog_one_typo(a text,b text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=public,pg_temp AS $$
DECLARE i integer; first_diff integer:=0; differences integer:=0;
BEGIN
  IF a !~ '^[a-z]{5,24}$' OR b !~ '^[a-z]{5,24}$' OR a=b OR abs(length(a)-length(b))>1 THEN RETURN false; END IF;
  IF length(a)=length(b) THEN
    FOR i IN 1..length(a) LOOP
      IF substr(a,i,1)<>substr(b,i,1) THEN
        differences:=differences+1;
        IF differences=1 THEN first_diff:=i; END IF;
        IF differences>2 THEN RETURN false; END IF;
      END IF;
    END LOOP;
    RETURN differences=1 OR (differences=2 AND substr(a,first_diff,2)=reverse(substr(b,first_diff,2)));
  END IF;
  IF length(a)<length(b) THEN
    FOR i IN 1..length(b) LOOP IF left(b,i-1)||substr(b,i+1)=a THEN RETURN true; END IF; END LOOP;
  ELSE
    FOR i IN 1..length(a) LOOP IF left(a,i-1)||substr(a,i+1)=b THEN RETURN true; END IF; END LOOP;
  END IF;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.ai_catalog_one_typo(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_catalog_one_typo(text,text) TO service_role;

CREATE FUNCTION public.ai_catalog_photo_notice(p_owner uuid,p_question text,p_result jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE share boolean; products jsonb; missing integer; total integer; notice text; answer text;
BEGIN
  IF jsonb_typeof(p_result->'products') IS DISTINCT FROM 'array' THEN RETURN p_result; END IF;
  total:=jsonb_array_length(p_result->'products');
  IF total=0 THEN RETURN p_result; END IF;
  SELECT coalesce(agent_share_images,false) INTO share FROM omni_settings WHERE owner_uid=p_owner;
  share:=coalesce(share,false);
  SELECT count(*) INTO missing FROM jsonb_array_elements(p_result->'products') p
    WHERE NOT share OR nullif(p->>'imageUrl','') IS NULL;
  IF NOT share THEN
    SELECT jsonb_agg(p||jsonb_build_object('imageUrl',NULL) ORDER BY n) INTO products
      FROM jsonb_array_elements(p_result->'products') WITH ORDINALITY a(p,n);
    p_result:=jsonb_set(p_result,'{products}',products);
  END IF;
  IF missing=0 OR omni_agent_normalize(p_question) !~ '\m(foto|fotos|imagen|imagenes)\M' THEN RETURN p_result; END IF;
  notice:=CASE WHEN NOT share THEN 'No puedo compartir fotos del catálogo en este momento.'
    WHEN missing=total THEN 'No tengo fotos disponibles para compartir de estas opciones.'
    ELSE 'Algunas opciones no tienen foto disponible para compartir.' END;
  answer:=coalesce(p_result->>'answer','');
  IF length(answer)+length(notice)+1<=1000 THEN
    RETURN jsonb_set(p_result,'{answer}',to_jsonb(answer||E'\n'||notice));
  END IF;
  -- Keep the notice intact if the original list has reached the message limit.
  RETURN p_result||jsonb_build_object('answer',notice,'products','[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.ai_catalog_photo_notice(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

ALTER FUNCTION public.ai_omni_stock_page(uuid,text,uuid) RENAME TO ai_omni_stock_page_before_typo;
REVOKE ALL ON FUNCTION public.ai_omni_stock_page_before_typo(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_omni_stock_page(p_owner uuid,p_question text,p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE exact_result jsonb; q text; term text; replacement text; r record; matches integer:=0; result jsonb;
BEGIN
  exact_result:=ai_omni_stock_page_before_typo(p_owner,p_question,p_conversation);
  IF exact_result IS NOT NULL THEN RETURN ai_catalog_photo_notice(p_owner,p_question,exact_result); END IF;
  IF length(coalesce(p_question,''))>250 OR NOT EXISTS(
    SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock) THEN RETURN exact_result; END IF;
  q:=omni_agent_normalize(p_question);
  IF q !~ '\m(necesito|busco|quiero|tenes|tienen|hay|venden|precio|precios|cuanto|cuesta|sale|disponible|stock|foto|mostrame|mostrar|ver)\M'
    OR cardinality(omni_agent_terms(q)) NOT BETWEEN 1 AND 8 THEN RETURN NULL; END IF;
  -- Skip large catalogs instead of selecting a spelling from a partial vocabulary.
  IF (SELECT count(*) FROM (SELECT 1 FROM products WHERE user_id=p_owner AND stock>0
      AND NOT coalesce(catalog_only,false) AND sale_price>0 LIMIT 5001) bounded)>5000 THEN RETURN NULL; END IF;
  FOR r IN
    WITH vocabulary AS MATERIALIZED (
      SELECT DISTINCT w FROM products p CROSS JOIN LATERAL
        regexp_split_to_table(omni_agent_normalize(coalesce(p.name,'')||' '||coalesce(p.category,'')),' +') w
      WHERE p.user_id=p_owner AND p.stock>0 AND NOT coalesce(p.catalog_only,false) AND p.sale_price>0
        AND w ~ '^[a-z]{5,24}$'
    ), terms AS (SELECT unnest(omni_agent_terms(q)) w)
    SELECT t.w AS original,v.w AS corrected FROM terms t JOIN vocabulary v ON ai_catalog_one_typo(t.w,v.w)
    WHERE NOT EXISTS(SELECT 1 FROM vocabulary exact WHERE omni_agent_same_term(t.w,exact.w))
    ORDER BY length(v.w),v.w,t.w
  LOOP
    IF term IS NULL THEN term:=r.original; replacement:=r.corrected;
    ELSIF term<>r.original OR NOT omni_agent_same_term(replacement,r.corrected) THEN RETURN NULL;
    END IF;
    matches:=matches+1;
  END LOOP;
  IF matches=0 THEN RETURN NULL; END IF;
  result:=ai_omni_stock_page_before_typo(p_owner,regexp_replace(q,'\m'||term||'\M',replacement,'g'),p_conversation);
  IF result IS NULL THEN RETURN NULL; END IF;
  RETURN ai_catalog_photo_notice(p_owner,p_question,result)
    ||jsonb_build_object('search_correction',jsonb_build_object('from',term,'to',replacement));
END $$;
REVOKE ALL ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
