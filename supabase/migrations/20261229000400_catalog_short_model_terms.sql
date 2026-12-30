BEGIN;

-- A two-character model such as P9 is an exact catalog identifier.
-- Keep short ordinary words excluded from the search vocabulary.
CREATE OR REPLACE FUNCTION public.omni_agent_terms(p_text text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT coalesce(array_agg(DISTINCT w ORDER BY w),'{}'::text[])
  FROM regexp_split_to_table(omni_agent_normalize(left(coalesce(p_text,''),1500)),' +') w
  WHERE (length(w)>=3 OR w ~ '^[a-z][0-9]$|^[0-9][a-z]$') AND w NOT IN (
    'hola','buenas','buenos','dias','tardes','noches','necesito','busco','quiero','tenes','tienen','venden','precio','precios',
    'cuanto','cuesta','cuestan','sale','salen','vale','valen','barato','barata','baratos','baratas','economico','economica',
    'economicos','economicas','disponible','disponibles','stock','opciones','opcion','foto','fotos','imagen','imagenes',
    'mostrame','mostrar','mostra','ver','todos','todas','lista','listame','listado','catalogo','para','por','favor','con',
    'una','uno','del','los','las','que','mas','algo','tengo','tendras','puedes','podes','podrias','sobre','son','otros','otras',
    'otro','otra','siguiente','siguientes','continuar','alternativa','alternativas','modelo','modelos','esos','esas','ese','esa',
    'eso','este','esta','esto','anterior','mismo','misma','primero','primera','primer','segundo','segunda','tercero','tercera',
    'tercer','cuarto','cuarta','quinto','quinta','ultimo','ultima','cual','cuales','hay','gracias','porfa'
  )
$$;

COMMIT;
