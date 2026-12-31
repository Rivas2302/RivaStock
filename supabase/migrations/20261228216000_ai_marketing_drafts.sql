-- Editable private marketing drafts. No publication or dispatch integration.
BEGIN;
CREATE TABLE public.ai_marketing_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,photo_url text NOT NULL,title text NOT NULL CHECK(length(title) BETWEEN 1 AND 140),
  caption text NOT NULL CHECK(length(caption)<=2000),price numeric NOT NULL,brand_name text NOT NULL,
  logo_url text,accent text NOT NULL,revision integer NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner_uid,product_id) REFERENCES public.products(user_id,id) ON DELETE CASCADE
);
ALTER TABLE ai_marketing_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_marketing_drafts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_marketing_drafts TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_marketing_drafts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION public.ai_marketing_draft_manage(p_action text,p_id uuid DEFAULT NULL,p_data jsonb DEFAULT NULL,
  p_revision integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); d ai_marketing_drafts%ROWTYPE; p products%ROWTYPE;
  cfg catalog_config%ROWTYPE; result jsonb; photo text; q text;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT business_module_enabled(own,'ai') OR NOT business_module_enabled(own,'stock')
    THEN RAISE EXCEPTION 'Módulos no disponibles'; END IF;
  IF p_action='brand' THEN
    SELECT * INTO cfg FROM catalog_config WHERE user_id=own;
    RETURN jsonb_build_object('brand_name',coalesce(nullif(cfg.business_name,''),'Negocio'),
      'logo_url',CASE WHEN cfg.logo_url ~ '^https://' THEN cfg.logo_url END,
      'accent',CASE WHEN cfg.primary_color ~ '^#[0-9a-fA-F]{6}$' THEN cfg.primary_color ELSE '#16803c' END);
  ELSIF p_action='search' THEN
    q:=btrim(coalesce(p_data->>'query',''));
    IF length(q) NOT BETWEEN 2 AND 120 THEN RAISE EXCEPTION 'Búsqueda inválida'; END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO result FROM (
      SELECT id,name,sale_price AS price,coalesce((SELECT jsonb_agg(u ORDER BY n) FROM (
        SELECT DISTINCT ON (u) u,n FROM unnest(array_prepend(image_url,coalesce(images,'{}'::text[])))
          WITH ORDINALITY t(u,n) WHERE u ~ '^https://' ORDER BY u,n
      ) photos),'[]') AS photos
      FROM products WHERE user_id=own AND position(lower(q) in lower(name))>0
      ORDER BY name,id LIMIT 20
    ) x;
    RETURN result;
  ELSIF p_action='list' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.updated_at DESC),'[]') INTO result
      FROM (SELECT * FROM ai_marketing_drafts WHERE owner_uid=own ORDER BY updated_at DESC LIMIT 100) x;
    RETURN result;
  ELSIF p_action='get' THEN
    SELECT * INTO d FROM ai_marketing_drafts WHERE owner_uid=own AND id=p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Borrador inválido'; END IF;
    SELECT * INTO p FROM products WHERE user_id=own AND id=d.product_id;
    RETURN to_jsonb(d)||jsonb_build_object('current_price',p.sale_price);
  ELSIF p_action NOT IN ('save','delete','verify') THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO d FROM ai_marketing_drafts WHERE owner_uid=own AND id=p_id FOR UPDATE;
    IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'El borrador cambió'; END IF;
  END IF;
  IF p_action='delete' THEN
    IF p_id IS NULL THEN RAISE EXCEPTION 'Borrador inválido'; END IF;
    DELETE FROM ai_marketing_drafts WHERE id=d.id; RETURN '{"ok":true}'::jsonb;
  END IF;
  IF jsonb_typeof(p_data->'product_id') IS DISTINCT FROM 'string'
    OR (p_action='save' AND (length(btrim(coalesce(p_data->>'title',''))) NOT BETWEEN 1 AND 140
      OR length(coalesce(p_data->>'caption',''))>2000)) THEN RAISE EXCEPTION 'Contenido inválido'; END IF;
  SELECT * INTO p FROM products WHERE user_id=own AND id=(p_data->>'product_id')::uuid FOR SHARE;
  IF NOT FOUND OR p.sale_price IS DISTINCT FROM (p_data->>'price')::numeric OR p.sale_price<=0
    THEN RAISE EXCEPTION 'El precio cambió. Volvé a elegir el producto.'; END IF;
  photo:=p_data->>'photo_url';
  IF photo IS NULL OR photo !~ '^https://' OR NOT coalesce(photo=ANY(array_prepend(p.image_url,coalesce(p.images,'{}'::text[]))),false)
    THEN RAISE EXCEPTION 'Foto no autorizada'; END IF;
  IF p_action='verify' THEN RETURN '{"ok":true}'::jsonb; END IF;
  SELECT * INTO cfg FROM catalog_config WHERE user_id=own;
  IF p_id IS NULL THEN
    INSERT INTO ai_marketing_drafts(owner_uid,product_id,photo_url,title,caption,price,brand_name,logo_url,accent)
      VALUES(own,p.id,photo,btrim(p_data->>'title'),coalesce(p_data->>'caption',''),p.sale_price,
        coalesce(nullif(cfg.business_name,''),'Negocio'),CASE WHEN cfg.logo_url ~ '^https://' THEN cfg.logo_url END,
        CASE WHEN cfg.primary_color ~ '^#[0-9a-fA-F]{6}$' THEN cfg.primary_color ELSE '#16803c' END) RETURNING * INTO d;
  ELSE
    UPDATE ai_marketing_drafts SET product_id=p.id,photo_url=photo,title=btrim(p_data->>'title'),
      caption=coalesce(p_data->>'caption',''),price=p.sale_price,revision=revision+1,updated_at=now()
      WHERE id=d.id RETURNING * INTO d;
  END IF;
  RETURN to_jsonb(d);
END $$;
REVOKE ALL ON FUNCTION ai_marketing_draft_manage(text,uuid,jsonb,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_marketing_draft_manage(text,uuid,jsonb,integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
