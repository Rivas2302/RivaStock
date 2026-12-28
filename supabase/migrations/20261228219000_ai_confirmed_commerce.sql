-- Internal agents may prepare quotes/orders. Only an authenticated owner can
-- confirm. No reservation, payment, sale or external dispatch is performed.
BEGIN;
ALTER TABLE ai_agent_profiles ADD COLUMN action_keys text[] NOT NULL DEFAULT '{}'
  CHECK(action_keys <@ ARRAY['quote.create','order.create']::text[]);
INSERT INTO ai_agent_capabilities VALUES
  ('previsualizar_cambio','Preparar una propuesta con confirmación',NULL,'read'),
  ('proponer_desde_preview','Registrar una propuesta para revisión',NULL,'read');
INSERT INTO ai_actions_catalog(action_key,description,parameters_schema,requires_confirmation,module,kind,undoable)
  VALUES ('quote.create','Preparar presupuesto','{"type":"object"}',true,NULL,'write',false),
         ('order.create','Preparar pedido','{"type":"object"}',true,NULL,'write',false);

CREATE TABLE ai_commercial_action_links (
  request_id uuid PRIMARY KEY REFERENCES ai_action_requests(id) ON DELETE CASCADE,
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL, profile_revision integer NOT NULL,
  FOREIGN KEY(owner_uid,profile_id) REFERENCES ai_agent_profiles(owner_uid,id) ON DELETE CASCADE
);
ALTER TABLE ai_commercial_action_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_commercial_action_links FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_commercial_action_links TO service_role;
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ai_commercial_action_links
  FOR EACH ROW EXECUTE FUNCTION prevent_suspended_business_writes('owner_uid');

CREATE FUNCTION ai_agent_action_scope_manage(p_profile uuid,p_revision integer,p_actions text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); p ai_agent_profiles%ROWTYPE;
BEGIN
  IF own IS NULL OR auth.uid() IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF NOT business_module_enabled(own,'ai') OR p_actions IS NULL
    OR NOT p_actions <@ ARRAY['quote.create','order.create']::text[] THEN RAISE EXCEPTION 'Acciones inválidas'; END IF;
  SELECT * INTO p FROM ai_agent_profiles WHERE owner_uid=own AND id=p_profile FOR UPDATE;
  IF NOT FOUND OR p.revision IS DISTINCT FROM p_revision OR p.status='archived' THEN RAISE EXCEPTION 'El agente cambió'; END IF;
  UPDATE ai_agent_profiles SET action_keys=p_actions,
    tools=CASE WHEN cardinality(p_actions)>0 THEN
      ARRAY(SELECT DISTINCT unnest(tools||ARRAY['previsualizar_cambio','proponer_desde_preview']))
      ELSE array_remove(array_remove(tools,'previsualizar_cambio'),'proponer_desde_preview') END,
    status=CASE WHEN status='active' THEN 'paused' ELSE status END,revision=revision+1,updated_at=now()
    WHERE owner_uid=own AND id=p_profile;
  DELETE FROM ai_agent_job_snapshots WHERE owner_uid=own AND profile_id=p_profile;
  RETURN ai_agent_profile_manage('list',NULL,NULL,NULL);
END $$;
REVOKE ALL ON FUNCTION ai_agent_action_scope_manage(uuid,integer,text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_agent_action_scope_manage(uuid,integer,text[]) TO authenticated;

CREATE FUNCTION ai_agent_commercial_guard(p_owner uuid,p_worker uuid,p_job uuid,p_tool text,p_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; keys text[];
BEGIN
  agent:=ai_agent_job_guard('tool',p_owner,p_worker,p_job,p_tool);
  IF coalesce((agent->>'restricted')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'Agente inválido'; END IF;
  SELECT action_keys INTO keys FROM ai_agent_profiles WHERE owner_uid=p_owner AND id=(agent->>'id')::uuid
    AND status='active' AND revision=(agent->>'revision')::integer;
  IF p_action IS NULL OR p_action NOT IN ('quote.create','order.create') OR NOT coalesce(p_action=ANY(keys),false)
    THEN RAISE EXCEPTION 'Acción no autorizada para este agente'; END IF;
  RETURN agent;
END $$;
REVOKE ALL ON FUNCTION ai_agent_commercial_guard(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_agent_commercial_guard(uuid,uuid,uuid,text,text) TO service_role;

ALTER FUNCTION ai_action_preview(uuid,text,jsonb) RENAME TO ai_action_preview_before_commerce;
REVOKE ALL ON FUNCTION ai_action_preview_before_commerce(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION ai_action_preview(p_owner uuid,p_action_key text,p_params jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cust customers%ROWTYPE; prod products%ROWTYPE; item jsonb; items jsonb:='[]'; samples jsonb:='[]';
  ids uuid[]:='{}'; product_id uuid; qty integer; total numeric:=0; days integer; address text; available integer; snapshot jsonb;
BEGIN
  IF p_action_key IS NULL THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  IF p_action_key NOT IN ('quote.create','order.create') THEN
    RETURN ai_action_preview_before_commerce(p_owner,p_action_key,p_params);
  END IF;
  PERFORM business_require_active(p_owner);
  IF NOT business_module_enabled(p_owner,'ai') OR NOT has_permission(p_owner,'clientes','read')
    OR NOT has_permission(p_owner,'stock','read')
    OR (p_action_key='quote.create' AND NOT has_permission(p_owner,'presupuestos','write'))
    OR (p_action_key='order.create' AND NOT has_permission(p_owner,'pedidos','write')) THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF jsonb_typeof(p_params) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_params) k
    WHERE k NOT IN ('customer_id','items','address','valid_days')) OR jsonb_typeof(p_params->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_params->'items') NOT BETWEEN 1 AND 20
    THEN RAISE EXCEPTION 'Parámetros inválidos'; END IF;
  IF (p_params ? 'valid_days' AND jsonb_typeof(p_params->'valid_days') IS DISTINCT FROM 'number')
    OR (p_params ? 'address' AND jsonb_typeof(p_params->'address') IS DISTINCT FROM 'string') THEN RAISE EXCEPTION 'Parámetros inválidos'; END IF;
  BEGIN
    SELECT * INTO cust FROM customers WHERE user_id=p_owner AND id=(p_params->>'customer_id')::uuid;
    days:=coalesce((p_params->>'valid_days')::integer,15);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'Cliente o vigencia inválidos'; END;
  IF NOT FOUND OR cust.id IS NULL OR days NOT IN (7,15,30) THEN RAISE EXCEPTION 'Cliente o vigencia inválidos'; END IF;
  address:=coalesce(p_params->>'address','');
  IF length(address)>300 THEN RAISE EXCEPTION 'Dirección inválida'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_params->'items') LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(item) k
      WHERE k NOT IN ('product_id','quantity')) OR jsonb_typeof(item->'quantity') IS DISTINCT FROM 'number'
      OR coalesce(item->>'quantity','') !~ '^[0-9]{1,4}$' THEN RAISE EXCEPTION 'Ítem inválido'; END IF;
    BEGIN product_id:=(item->>'product_id')::uuid; qty:=(item->>'quantity')::integer;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'Ítem inválido'; END;
    IF product_id IS NULL OR product_id=ANY(ids) OR qty NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Ítem inválido o repetido'; END IF;
    ids:=array_append(ids,product_id);
    SELECT * INTO prod FROM products WHERE user_id=p_owner AND id=product_id AND NOT coalesce(catalog_only,false);
    IF NOT FOUND OR prod.sale_price<=0 THEN RAISE EXCEPTION 'Producto inválido'; END IF;
    available:=prod.stock;
    IF coalesce((SELECT holdings_enabled FROM inventory_operation_settings WHERE user_id=p_owner),false) THEN
      SELECT h.stock INTO available FROM inventory_holdings h WHERE h.user_id=p_owner AND h.product_id=prod.id
        AND h.inventory_owner_id=prod.inventory_owner_id AND h.active;
    END IF;
    IF available IS NULL OR available<qty THEN RAISE EXCEPTION 'Stock insuficiente para %',prod.name; END IF;
    total:=total+prod.sale_price*qty;
    items:=items||jsonb_build_array(jsonb_build_object('productId',prod.id,'productName',prod.name,
      'quantity',qty,'unitPrice',prod.sale_price,'stock',available,'subtotal',prod.sale_price*qty));
    samples:=samples||jsonb_build_array(jsonb_build_object('producto',prod.name,'cantidad',qty,'precio_venta',prod.sale_price));
  END LOOP;
  snapshot:=jsonb_build_object('cliente',cust.name,'customer_id',cust.id,'items',items,'total',total,
    'direccion',address,'dias_vigencia',days);
  RETURN jsonb_build_object('ok',true,'preview_id',gen_random_uuid(),'resumen',
    CASE WHEN p_action_key='quote.create' THEN 'Preparar presupuesto para ' ELSE 'Preparar pedido para ' END||cust.name,
    'antes',NULL,'despues',snapshot,'cantidad',jsonb_array_length(items),'ejemplos',samples);
END $$;
REVOKE ALL ON FUNCTION ai_action_preview(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_action_preview(uuid,text,jsonb) TO service_role;

CREATE FUNCTION ai_agent_commercial_propose(p_owner uuid,p_worker uuid,p_job uuid,p_chat uuid,p_action text,p_params jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE agent jsonb; result jsonb;
BEGIN
  agent:=ai_agent_commercial_guard(p_owner,p_worker,p_job,'proponer_desde_preview',p_action);
  result:=ai_action_propose(p_owner,p_job,p_chat,p_action,p_params);
  INSERT INTO ai_commercial_action_links VALUES((result->>'request_id')::uuid,p_owner,(agent->>'id')::uuid,(agent->>'revision')::integer);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION ai_agent_commercial_propose(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ai_agent_commercial_propose(uuid,uuid,uuid,uuid,text,jsonb) TO service_role;

ALTER FUNCTION ai_action_confirm(uuid) RENAME TO ai_action_confirm_before_commerce;
REVOKE ALL ON FUNCTION ai_action_confirm_before_commerce(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION ai_action_confirm(p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); req ai_action_requests%ROWTYPE; link ai_commercial_action_links%ROWTYPE;
  preview jsonb; ids uuid[]; item jsonb; saved uuid; n bigint; quote_number text; snapshot jsonb; order_items jsonb:='[]';
  cust customers%ROWTYPE;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'No autenticado'; END IF;
  SELECT * INTO req FROM ai_action_requests WHERE id=p_request_id AND user_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Propuesta inválida'; END IF;
  IF req.action_key NOT IN ('quote.create','order.create') THEN RETURN ai_action_confirm_before_commerce(p_request_id); END IF;
  IF EXISTS(SELECT 1 FROM collaborators WHERE user_uid=actor AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Solo el propietario puede confirmar'; END IF;
  IF req.action_state='confirmed' THEN RETURN coalesce(req.result,'{}'); END IF;
  IF req.action_state<>'pending' OR req.expires_at IS NULL OR req.expires_at<=now() THEN RAISE EXCEPTION 'La propuesta venció o ya no está pendiente'; END IF;
  SELECT * INTO link FROM ai_commercial_action_links WHERE request_id=req.id;
  IF FOUND AND NOT EXISTS(SELECT 1 FROM ai_agent_profiles p JOIN ai_chat_agent_bindings b
    ON b.owner_uid=p.owner_uid AND b.profile_id=p.id WHERE p.owner_uid=actor AND p.id=link.profile_id
      AND p.revision=link.profile_revision AND p.status='active' AND req.action_key=ANY(p.action_keys)
      AND b.chat_id=req.chat_id) THEN RAISE EXCEPTION 'El agente cambió. Prepará otra propuesta.'; END IF;
  PERFORM business_require_active(actor);
  SELECT array_agg((x->>'product_id')::uuid ORDER BY (x->>'product_id')::uuid) INTO ids
    FROM jsonb_array_elements(req.params->'items') x;
  PERFORM lock_inventory_products(actor,ids);
  PERFORM 1 FROM products WHERE user_id=actor AND id=ANY(ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM inventory_holdings WHERE user_id=actor AND product_id=ANY(ids) AND active FOR UPDATE;
  SELECT * INTO cust FROM customers WHERE user_id=actor AND id=(req.params->>'customer_id')::uuid FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente inválido'; END IF;
  preview:=ai_action_preview(actor,req.action_key,req.params);
  IF req.draft_content->'after' IS DISTINCT FROM preview->'despues'
    OR req.draft_content->'count' IS DISTINCT FROM preview->'cantidad' THEN
    RAISE EXCEPTION 'Los datos cambiaron. Prepará otra propuesta.'; END IF;
  snapshot:=preview->'despues';
  IF req.action_key='quote.create' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,42));
    SELECT coalesce(max(substring(number from 6)::bigint),0)+1 INTO n FROM quotes
      WHERE user_id=actor AND number ~ '^PRES-[0-9]{1,12}$';
    quote_number:='PRES-'||lpad(n::text,greatest(4,length(n::text)),'0');
    INSERT INTO quotes(user_id,number,client_id,client_name,client_phone,client_email,items,subtotal,discount,total,
      status,valid_days,expires_at,notes)
      VALUES(actor,quote_number,cust.id,cust.name,cust.phone,cust.email,snapshot->'items',
        (snapshot->>'total')::numeric,0,(snapshot->>'total')::numeric,'draft',
        (snapshot->>'dias_vigencia')::integer,now()+make_interval(days=>(snapshot->>'dias_vigencia')::integer),
        'Preparado por agente IA con confirmación') RETURNING id INTO saved;
  ELSE
    FOR item IN SELECT value FROM jsonb_array_elements(snapshot->'items') LOOP
      order_items:=order_items||jsonb_build_array(jsonb_build_object('productId',item->'productId','productName',item->'productName',
        'quantity',item->'quantity','price',item->'unitPrice'));
    END LOOP;
    INSERT INTO orders(user_id,date,customer_name,customer_phone,customer_email,customer_address,items,total,status,is_read,delivery_method)
      VALUES(actor,current_date,cust.name,coalesce(cust.phone,''),coalesce(cust.email,''),snapshot->>'direccion',order_items,
        (snapshot->>'total')::numeric,'Nuevo',false,CASE WHEN snapshot->>'direccion'='' THEN 'pickup' ELSE 'shipping' END)
      RETURNING id INTO saved;
  END IF;
  UPDATE ai_action_requests SET action_state='confirmed',result=jsonb_build_object('ok',true,'id',saved),
    executed_at=now(),updated_at=now() WHERE id=req.id;
  RETURN jsonb_build_object('ok',true,'id',saved);
END $$;
REVOKE ALL ON FUNCTION ai_action_confirm(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_action_confirm(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
