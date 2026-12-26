BEGIN;
ALTER TABLE public.omni_conversations ADD COLUMN customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL;
CREATE TABLE public.omni_crm_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  actor_uid uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('link','quote','order')),
  snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed')),
  result_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner_uid,conversation_id) REFERENCES public.omni_conversations(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE public.omni_crm_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.omni_crm_proposals FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.omni_crm_proposals TO service_role;

CREATE FUNCTION public.omni_crm_options(p_query text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE own uuid := omni_owner_for('read'); actor uuid := auth.uid(); customers_json jsonb; products_json jsonb;
BEGIN
  IF own IS NULL OR NOT has_permission(actor,'clientes','read') OR NOT has_permission(actor,'stock','read')
    THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO customers_json FROM (
    SELECT id,name FROM customers WHERE user_id = own AND length(trim(coalesce(p_query,''))) >= 2
      AND position(lower(left(p_query,100)) in lower(name)) > 0 ORDER BY name LIMIT 15
  ) x;
  SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO products_json FROM (
    SELECT id,name,sale_price FROM products WHERE user_id = own AND length(trim(coalesce(p_query,''))) >= 2
      AND position(lower(left(p_query,100)) in lower(name)) > 0 AND NOT catalog_only ORDER BY name LIMIT 15
  ) x;
  RETURN jsonb_build_object('customers',customers_json,'products',products_json);
END;
$$;

CREATE FUNCTION public.omni_crm_propose(p_conversation uuid, p_kind text, p_customer uuid,
  p_items jsonb DEFAULT '[]', p_address text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE own uuid := omni_owner_for('write'); actor uuid := auth.uid(); cust customers%ROWTYPE;
  prod products%ROWTYPE; item jsonb; items jsonb := '[]'; qty integer; total numeric := 0; proposal uuid;
BEGIN
  IF own IS NULL OR NOT has_permission(actor,'clientes','read')
    OR (p_kind = 'quote' AND NOT has_permission(actor,'presupuestos','write'))
    OR (p_kind = 'order' AND NOT has_permission(actor,'pedidos','write'))
    OR (p_kind <> 'link' AND NOT has_permission(actor,'stock','read'))
    OR p_kind NOT IN ('link','quote','order') OR length(coalesce(p_address,'')) > 300 THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF NOT EXISTS (SELECT 1 FROM omni_conversations WHERE id = p_conversation AND owner_uid = own) THEN RAISE EXCEPTION 'Conversación inexistente'; END IF;
  SELECT * INTO cust FROM customers WHERE id = p_customer AND user_id = own;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente inexistente'; END IF;
  IF p_kind <> 'link' THEN
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Ítems inválidos'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
      qty := (item->>'quantity')::integer;
      IF qty IS NULL OR qty NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Cantidad inválida'; END IF;
      SELECT * INTO prod FROM products WHERE id = (item->>'productId')::uuid AND user_id = own AND NOT catalog_only;
      IF NOT FOUND OR prod.sale_price < 0 THEN RAISE EXCEPTION 'Producto inválido'; END IF;
      total := total + prod.sale_price * qty;
      items := items || jsonb_build_array(jsonb_build_object('productId',prod.id,'productName',prod.name,
        'quantity',qty,'unitPrice',prod.sale_price,'subtotal',prod.sale_price*qty));
    END LOOP;
  END IF;
  item := jsonb_build_object('customerId',cust.id,'customerName',cust.name,'items',items,'total',total,'address',coalesce(p_address,''));
  INSERT INTO omni_crm_proposals(owner_uid,conversation_id,actor_uid,kind,snapshot)
    VALUES(own,p_conversation,actor,p_kind,item) RETURNING id INTO proposal;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,'crm_proposed',proposal::text);
  RETURN jsonb_build_object('id',proposal,'kind',p_kind,'snapshot',item);
END;
$$;

CREATE FUNCTION public.omni_crm_confirm(p_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE own uuid := omni_owner_for('write'); actor uuid := auth.uid(); p omni_crm_proposals%ROWTYPE;
  cust customers%ROWTYPE; prod products%ROWTYPE; item jsonb; order_items jsonb := '[]'; result uuid;
  n bigint; quote_number text;
BEGIN
  SELECT * INTO p FROM omni_crm_proposals WHERE id = p_id AND owner_uid = own FOR UPDATE;
  IF NOT FOUND OR NOT has_permission(actor,'clientes','read')
    OR (p.kind = 'quote' AND NOT has_permission(actor,'presupuestos','write'))
    OR (p.kind = 'order' AND NOT has_permission(actor,'pedidos','write'))
    OR (p.kind <> 'link' AND NOT has_permission(actor,'stock','read')) THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p.status = 'confirmed' THEN RETURN p.result_id; END IF;
  SELECT * INTO cust FROM customers WHERE id = (p.snapshot->>'customerId')::uuid AND user_id = own;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente inexistente'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p.snapshot->'items') LOOP
    SELECT * INTO prod FROM products WHERE id = (item->>'productId')::uuid AND user_id = own AND NOT catalog_only FOR SHARE;
    IF NOT FOUND OR prod.sale_price <> (item->>'unitPrice')::numeric OR prod.name <> item->>'productName'
      THEN RAISE EXCEPTION 'Cambió el producto o precio. Prepará otra propuesta.'; END IF;
    order_items := order_items || jsonb_build_array(jsonb_build_object('productId',prod.id,'productName',prod.name,
      'quantity',(item->>'quantity')::integer,'price',prod.sale_price));
  END LOOP;
  IF p.kind = 'link' THEN
    UPDATE omni_conversations SET customer_id = cust.id WHERE id = p.conversation_id AND owner_uid = own;
    result := cust.id;
  ELSIF p.kind = 'quote' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,42));
    SELECT coalesce(max(substring(number from 6)::bigint),0)+1 INTO n FROM quotes
      WHERE user_id = own AND number ~ '^PRES-[0-9]{1,12}$';
    quote_number := 'PRES-' || lpad(n::text, greatest(4,length(n::text)), '0');
    INSERT INTO quotes(user_id,number,client_id,client_name,client_phone,client_email,items,subtotal,discount,total,
      status,valid_days,expires_at,notes)
      VALUES(own,quote_number,cust.id,cust.name,cust.phone,cust.email,p.snapshot->'items',
        (p.snapshot->>'total')::numeric,0,(p.snapshot->>'total')::numeric,'draft',15,now()+interval '15 days',
        'Preparado desde la bandeja omnicanal') RETURNING id INTO result;
  ELSE
    INSERT INTO orders(user_id,date,customer_name,customer_phone,customer_email,customer_address,items,total,status,is_read)
      VALUES(own,current_date,cust.name,coalesce(cust.phone,''),coalesce(cust.email,''),p.snapshot->>'address',
        order_items,(p.snapshot->>'total')::numeric,'Nuevo',false) RETURNING id INTO result;
  END IF;
  UPDATE omni_crm_proposals SET status = 'confirmed', result_id = result WHERE id = p.id;
  INSERT INTO omni_audit(owner_uid,actor_uid,action,subject_id) VALUES(own,actor,'crm_confirmed_'||p.kind,p.id::text);
  RETURN result;
END;
$$;
-- Only records explicitly created from this conversation can be queried.
CREATE FUNCTION public.omni_crm_status(p_conversation uuid)
RETURNS TABLE(kind text, status text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT 'quote'::text,q.status::text,p.created_at FROM omni_crm_proposals p
    JOIN quotes q ON q.id = p.result_id AND q.user_id = p.owner_uid
    WHERE p.owner_uid = omni_owner_for('read') AND p.conversation_id = p_conversation
      AND p.kind = 'quote' AND p.status = 'confirmed' AND has_permission(auth.uid(),'presupuestos','read')
  UNION ALL
  SELECT 'order'::text,o.status::text,p.created_at FROM omni_crm_proposals p
    JOIN orders o ON o.id = p.result_id AND o.user_id = p.owner_uid
    WHERE p.owner_uid = omni_owner_for('read') AND p.conversation_id = p_conversation
      AND p.kind = 'order' AND p.status = 'confirmed' AND has_permission(auth.uid(),'pedidos','read')
  ORDER BY 3 DESC LIMIT 10;
$$;
-- Runs only for an owner who explicitly enabled retention and configured the scheduled dispatcher.
CREATE FUNCTION public.omni_retention_cleanup()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s omni_settings%ROWTYPE; cutoff timestamptz; n integer := 0; removed integer;
BEGIN
  FOR s IN SELECT * FROM omni_settings WHERE retention_enabled
    AND (last_cleanup_at IS NULL OR last_cleanup_at < now() - interval '1 day') FOR UPDATE SKIP LOCKED LOOP
    cutoff := now() - make_interval(days => s.retention_days);
    DELETE FROM omni_messages WHERE owner_uid = s.owner_uid AND occurred_at < cutoff;
    GET DIAGNOSTICS removed = ROW_COUNT; n := n + removed;
    DELETE FROM omni_events WHERE owner_uid = s.owner_uid AND received_at < cutoff;
    DELETE FROM omni_notes WHERE owner_uid = s.owner_uid AND created_at < cutoff;
    DELETE FROM omni_suggestions WHERE owner_uid = s.owner_uid AND created_at < cutoff;
    DELETE FROM omni_crm_proposals WHERE owner_uid = s.owner_uid AND created_at < cutoff;
    DELETE FROM omni_outbox WHERE owner_uid = s.owner_uid AND created_at < cutoff AND status IN ('accepted','failed','cancelled');
    DELETE FROM omni_conversations c WHERE c.owner_uid = s.owner_uid AND c.last_at < cutoff
      AND NOT EXISTS (SELECT 1 FROM omni_outbox o WHERE o.conversation_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM omni_notes a WHERE a.conversation_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM omni_crm_proposals p WHERE p.conversation_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM omni_messages m WHERE m.conversation_id = c.id);
    UPDATE omni_settings SET last_cleanup_at = now() WHERE owner_uid = s.owner_uid;
    INSERT INTO omni_audit(owner_uid,action,subject_id) VALUES(s.owner_uid,'retention_cleanup',removed::text);
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.omni_crm_options(text), public.omni_crm_propose(uuid,text,uuid,jsonb,text),
  public.omni_crm_confirm(uuid), public.omni_crm_status(uuid), public.omni_retention_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.omni_crm_options(text), public.omni_crm_propose(uuid,text,uuid,jsonb,text),
  public.omni_crm_confirm(uuid), public.omni_crm_status(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.omni_retention_cleanup() TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
