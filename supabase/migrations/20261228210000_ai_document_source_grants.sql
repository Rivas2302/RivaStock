-- Version-specific audience grants. No existing document is implicitly shared.
BEGIN;
ALTER TABLE public.knowledge_document_versions
  ADD CONSTRAINT knowledge_version_document_identity UNIQUE (user_id,document_id,id);
CREATE TABLE public.ai_document_source_grants (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  version_id uuid NOT NULL,
  destination text NOT NULL CHECK (destination IN ('atencion','ventas','marketing','stock','administracion','interno','catalogo')),
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,document_id,version_id,destination),
  FOREIGN KEY(owner_uid,document_id,version_id)
    REFERENCES public.knowledge_document_versions(user_id,document_id,id) ON DELETE CASCADE
);
ALTER TABLE public.ai_document_source_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_document_source_grants FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_document_source_grants TO service_role;

-- The owner is resolved from the authenticated session, never from the request.
CREATE FUNCTION public.ai_document_source_manage(p_action text,p_document uuid,p_version uuid DEFAULT NULL,p_destination text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid; d knowledge_documents%ROWTYPE; result jsonb;
BEGIN
  own:=knowledge_owner_for(CASE WHEN p_action='list' THEN 'read' ELSE 'write' END);
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action NOT IN ('list','grant','revoke') THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  SELECT * INTO d FROM knowledge_documents WHERE user_id=own AND id=p_document
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Documento inválido'; END IF;
  IF p_action<>'list' THEN
    IF omni_owner_for('admin') IS DISTINCT FROM own THEN RAISE EXCEPTION 'Sin permiso'; END IF;
    IF p_destination IS NULL OR p_destination NOT IN ('atencion','ventas','marketing','stock','administracion','interno','catalogo')
      THEN RAISE EXCEPTION 'Destino inválido'; END IF;
    IF p_action='grant' THEN
      IF p_version IS NULL OR d.status<>'published' OR NOT d.rag_enabled OR d.index_status<>'ready'
        OR d.published_version_id IS DISTINCT FROM p_version OR d.indexed_version_id IS DISTINCT FROM p_version
        THEN RAISE EXCEPTION 'La versión debe estar publicada e indexada'; END IF;
      INSERT INTO ai_document_source_grants(owner_uid,document_id,version_id,destination,granted_by)
        VALUES(own,p_document,p_version,p_destination,auth.uid()) ON CONFLICT DO NOTHING;
    ELSE
      DELETE FROM ai_document_source_grants WHERE owner_uid=own AND document_id=p_document AND destination=p_destination;
    END IF;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('version_id',version_id,'destination',destination)),'[]')
    INTO result FROM ai_document_source_grants WHERE owner_uid=own AND document_id=p_document;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_document_source_manage(text,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_document_source_manage(text,uuid,uuid,text) TO authenticated;

-- Revocation invalidates pending work before it can be dispatched.
CREATE FUNCTION public.ai_source_revoke_invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
    WHERE owner_uid=OLD.owner_uid AND status IN ('pending','processing','ready');
  UPDATE omni_outbox SET status='cancelled',error_code='source_revoked'
    WHERE owner_uid=OLD.owner_uid AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  RETURN OLD;
END $$;
CREATE TRIGGER ai_source_revoke_invalidate AFTER DELETE ON public.ai_document_source_grants
  FOR EACH ROW EXECUTE FUNCTION public.ai_source_revoke_invalidate();

CREATE FUNCTION public.ai_source_document_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.published_version_id IS DISTINCT FROM OLD.published_version_id
    OR NEW.status<>'published' OR NOT NEW.rag_enabled
    OR NEW.indexed_version_id IS DISTINCT FROM OLD.indexed_version_id THEN
    DELETE FROM ai_document_source_grants WHERE owner_uid=NEW.user_id AND document_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_source_document_changed AFTER UPDATE OF published_version_id,indexed_version_id,status,rag_enabled
  ON public.knowledge_documents FOR EACH ROW EXECUTE FUNCTION public.ai_source_document_changed();
REVOKE ALL ON FUNCTION public.ai_source_revoke_invalidate(),public.ai_source_document_changed() FROM PUBLIC,anon,authenticated;

-- Approved historical turns are imported by stable identity. Only assignments
-- select the active revision for a destination.
ALTER TABLE public.omni_agent_training_turns ADD CONSTRAINT omni_training_owner_identity UNIQUE(owner_uid,id);
CREATE TABLE public.ai_teaching_versions (
  owner_uid uuid NOT NULL,
  teaching_id uuid NOT NULL,
  id uuid NOT NULL,
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 2 AND 1200),
  created_at timestamptz NOT NULL,
  PRIMARY KEY(owner_uid,id),
  UNIQUE(owner_uid,teaching_id,id),
  FOREIGN KEY(owner_uid,id) REFERENCES public.omni_agent_training_turns(owner_uid,id) ON DELETE CASCADE
);
CREATE TABLE public.ai_teaching_assignments (
  owner_uid uuid NOT NULL,
  teaching_id uuid NOT NULL,
  version_id uuid NOT NULL,
  destination text NOT NULL CHECK (destination IN ('atencion','ventas','marketing','stock','administracion','interno')),
  PRIMARY KEY(owner_uid,teaching_id,destination),
  FOREIGN KEY(owner_uid,teaching_id,version_id)
    REFERENCES public.ai_teaching_versions(owner_uid,teaching_id,id) ON DELETE CASCADE
);
ALTER TABLE public.ai_teaching_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_teaching_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_teaching_versions,public.ai_teaching_assignments FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_teaching_versions,public.ai_teaching_assignments TO service_role;

WITH RECURSIVE lineage AS (
  SELECT id,owner_uid,id AS root,ARRAY[id] AS path FROM omni_agent_training_turns WHERE replaces_id IS NULL
  UNION ALL
  SELECT t.id,t.owner_uid,l.root,l.path||t.id FROM omni_agent_training_turns t
    JOIN lineage l ON t.replaces_id=l.id AND t.owner_uid=l.owner_uid WHERE NOT t.id=ANY(l.path)
)
INSERT INTO ai_teaching_versions(owner_uid,teaching_id,id,content,created_at)
  SELECT t.owner_uid,l.root,t.id,t.proposal,t.created_at FROM omni_agent_training_turns t
  JOIN lineage l ON l.id=t.id AND l.owner_uid=t.owner_uid
  WHERE t.status IN ('approved','superseded') AND t.proposal IS NOT NULL;
INSERT INTO ai_teaching_assignments(owner_uid,teaching_id,version_id,destination)
  SELECT v.owner_uid,v.teaching_id,v.id,'atencion' FROM ai_teaching_versions v
  JOIN omni_agent_training_turns t ON t.id=v.id AND t.owner_uid=v.owner_uid WHERE t.status='approved';

CREATE FUNCTION public.ai_teaching_sync_turn() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE root_id uuid;
BEGIN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.status='approved' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    SELECT teaching_id INTO root_id FROM ai_teaching_versions WHERE owner_uid=NEW.owner_uid AND id=NEW.replaces_id;
    root_id:=coalesce(root_id,NEW.id);
    INSERT INTO ai_teaching_versions(owner_uid,teaching_id,id,content,created_at)
      VALUES(NEW.owner_uid,root_id,NEW.id,NEW.proposal,NEW.created_at) ON CONFLICT(owner_uid,id) DO NOTHING;
    -- New teachings retain the legacy Attention scope. Replacements inherit
    -- only the previously assigned destinations in the approval transaction.
    IF NEW.replaces_id IS NULL THEN
      INSERT INTO ai_teaching_assignments(owner_uid,teaching_id,version_id,destination)
        VALUES(NEW.owner_uid,root_id,NEW.id,'atencion')
        ON CONFLICT(owner_uid,teaching_id,destination) DO UPDATE SET version_id=EXCLUDED.version_id;
    END IF;
  ELSIF TG_OP='UPDATE' AND OLD.status='approved' AND NEW.status<>'approved' THEN
    DELETE FROM ai_teaching_assignments WHERE owner_uid=NEW.owner_uid AND version_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_teaching_sync_turn AFTER INSERT OR UPDATE OF status OR DELETE
  ON public.omni_agent_training_turns FOR EACH ROW EXECUTE FUNCTION public.ai_teaching_sync_turn();
REVOKE ALL ON FUNCTION public.ai_teaching_sync_turn() FROM PUBLIC,anon,authenticated;

-- Resolve only explicitly assigned revisions for the requested audience.
CREATE FUNCTION public.ai_teaching_rules(p_owner uuid,p_destination text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(v.content ORDER BY v.created_at,v.id),'[]'::jsonb)
  FROM ai_teaching_assignments a JOIN ai_teaching_versions v
    ON v.owner_uid=a.owner_uid AND v.teaching_id=a.teaching_id AND v.id=a.version_id
  WHERE a.owner_uid=p_owner AND a.destination=p_destination
$$;
REVOKE ALL ON FUNCTION public.ai_teaching_rules(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_teaching_rules(uuid,text) TO service_role;

CREATE FUNCTION public.ai_teaching_invalidate_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid;
BEGIN
  IF TG_OP='UPDATE' AND OLD.version_id=NEW.version_id THEN RETURN NEW; END IF;
  IF TG_OP='DELETE' THEN own:=OLD.owner_uid; ELSE own:=NEW.owner_uid; END IF;
  IF (TG_OP='DELETE' AND OLD.destination='atencion') OR
     (TG_OP<>'DELETE' AND NEW.destination='atencion') THEN
    UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
      WHERE owner_uid=own AND status IN ('pending','processing','ready');
    UPDATE omni_outbox SET status='cancelled',error_code='teaching_assignment_changed'
      WHERE owner_uid=own AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_teaching_invalidate_assignment AFTER INSERT OR UPDATE OR DELETE
  ON public.ai_teaching_assignments FOR EACH ROW EXECUTE FUNCTION public.ai_teaching_invalidate_assignment();
REVOKE ALL ON FUNCTION public.ai_teaching_invalidate_assignment() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.ai_teaching_assignment_manage(p_action text,p_version uuid DEFAULT NULL,
  p_destination text DEFAULT NULL,p_expected uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); root_id uuid; active_id uuid; result jsonb;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_action NOT IN ('list','grant','revoke') THEN RAISE EXCEPTION 'Acción inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  SELECT teaching_id INTO root_id FROM ai_teaching_versions WHERE owner_uid=own AND id=p_version;
  IF p_action<>'list' THEN
    IF root_id IS NULL OR p_destination IS NULL OR p_destination NOT IN
      ('atencion','ventas','marketing','stock','administracion','interno') THEN RAISE EXCEPTION 'Asignación inválida'; END IF;
    IF NOT EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_version AND status='approved')
      THEN RAISE EXCEPTION 'Versión no vigente'; END IF;
    SELECT version_id INTO active_id FROM ai_teaching_assignments
      WHERE owner_uid=own AND teaching_id=root_id AND destination=p_destination;
    IF active_id IS DISTINCT FROM p_expected AND NOT (p_action='grant' AND active_id=p_version)
      THEN RAISE EXCEPTION 'La asignación cambió'; END IF;
    IF p_action='grant' THEN
      INSERT INTO ai_teaching_assignments VALUES(own,root_id,p_version,p_destination)
        ON CONFLICT(owner_uid,teaching_id,destination) DO UPDATE SET version_id=EXCLUDED.version_id;
    ELSE
      DELETE FROM ai_teaching_assignments WHERE owner_uid=own AND teaching_id=root_id
        AND destination=p_destination AND version_id=p_version;
    END IF;
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') INTO result FROM ai_teaching_assignments a
    WHERE a.owner_uid=own AND (p_version IS NULL OR a.teaching_id=root_id);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.ai_teaching_assignment_manage(text,uuid,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_teaching_assignment_manage(text,uuid,text,uuid) TO authenticated;

-- Rebuild references from accepted deliveries in this conversation only.
-- Prices and availability are deliberately excluded.
CREATE FUNCTION public.ai_omni_task_state(p_owner uuid,p_conversation uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE latest omni_suggestions%ROWTYPE; listed jsonb; seen jsonb; amount text;
BEGIN
  SELECT s.* INTO latest FROM omni_suggestions s WHERE s.owner_uid=p_owner AND s.conversation_id=p_conversation
    AND s.created_at>now()-interval '24 hours' AND nullif(s.sources->>'stockQuery','') IS NOT NULL
    AND EXISTS(SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.auto_suggestion_id=s.id
      AND o.request_key=s.id AND o.status='accepted')
    ORDER BY s.created_at DESC,s.id DESC LIMIT 1;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.conversation_id=p_conversation
    AND o.auto_suggestion_id IS NULL AND o.status='accepted' AND o.created_at>latest.created_at) THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(e.value->>'id' ORDER BY e.n),'[]') INTO listed
    FROM jsonb_array_elements(coalesce(latest.sources->'products','[]')) WITH ORDINALITY e(value,n)
    WHERE EXISTS(SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.auto_suggestion_id=latest.id
      AND o.status='accepted' AND (o.auto_product_id::text=e.value->>'id'
        OR (o.auto_product_id IS NULL AND position(lower(e.value->>'name') in lower(o.body))>0)));
  SELECT coalesce(jsonb_agg(x.id ORDER BY x.last_seen DESC,x.id),'[]') INTO seen FROM (
    SELECT e.value->>'id' AS id,max(s.created_at) AS last_seen
    FROM omni_suggestions s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.sources->'products','[]')) e(value)
    WHERE s.owner_uid=p_owner AND s.conversation_id=p_conversation AND s.created_at>now()-interval '24 hours'
      AND s.sources->>'stockQuery'=latest.sources->>'stockQuery'
      AND EXISTS(SELECT 1 FROM omni_outbox o WHERE o.owner_uid=p_owner AND o.auto_suggestion_id=s.id
        AND o.status='accepted' AND (o.auto_product_id::text=e.value->>'id'
          OR (o.auto_product_id IS NULL AND position(lower(e.value->>'name') in lower(o.body))>0)))
    GROUP BY e.value->>'id' ORDER BY max(s.created_at) DESC,e.value->>'id' LIMIT 200
  ) x;
  amount:=substring(lower(latest.sources->>'stockQuery')
    FROM '(?:hasta|presupuesto de|presupuesto|menos de|m[aá]ximo) *[$]? *([0-9][0-9.,]*)');
  RETURN jsonb_build_object('query',latest.sources->>'stockQuery','last_delivered_ids',listed,
    'delivered_ids',seen,'references_may_be_incomplete',jsonb_array_length(seen)>=200,
    'budget_text',amount,'currency',CASE WHEN amount IS NOT NULL THEN 'ARS' END);
END $$;
REVOKE ALL ON FUNCTION public.ai_omni_task_state(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_task_state(uuid,uuid) TO service_role;

-- Scoped copy of the current product search. Legacy businesses keep their original path.
CREATE OR REPLACE FUNCTION public.ai_omni_stock_page(p_owner uuid, p_question text, p_conversation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE cfg omni_settings%ROWTYPE; q text; f jsonb; products jsonb; answer text; is_cheap boolean; v_query text; v_seen uuid[] := '{}'::uuid[]; v_more boolean := false; v_has_more boolean := false; v_previous jsonb; v_faq_answer text; v_terms text[]; v_prev_terms text[]; v_new_terms text[]; v_overlap boolean; v_ref integer; v_selected jsonb; v_only uuid[] := '{}'::uuid[]; v_color_pattern text; v_delivered jsonb;
BEGIN
  SELECT * INTO cfg FROM omni_settings WHERE owner_uid=p_owner;
  IF NOT FOUND THEN RETURN NULL; END IF;
  q := omni_agent_normalize(left(p_question,1500));
  IF q='' THEN RETURN NULL; END IF;
  v_query:=left(p_question,1500);
  v_terms:=omni_agent_terms(q);
  IF p_conversation IS NOT NULL THEN
    SELECT s.sources INTO v_previous FROM omni_suggestions s JOIN omni_outbox o
      ON o.owner_uid=s.owner_uid AND o.auto_suggestion_id=s.id AND o.request_key=s.id AND o.status='accepted'
      WHERE s.owner_uid=p_owner AND s.conversation_id=p_conversation AND s.created_at>now()-interval '24 hours'
        AND jsonb_typeof(s.sources->'products')='array' AND jsonb_array_length(s.sources->'products')>0
        AND nullif(s.sources->>'stockQuery','') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM omni_suggestions newer JOIN omni_outbox sent
          ON sent.owner_uid=newer.owner_uid AND sent.auto_suggestion_id=newer.id AND sent.request_key=newer.id AND sent.status='accepted'
          WHERE newer.owner_uid=p_owner AND newer.conversation_id=p_conversation
            AND (newer.created_at,newer.id)>(s.created_at,s.id) AND nullif(newer.sources->>'stockQuery','') IS NULL)
        AND NOT EXISTS (SELECT 1 FROM omni_outbox manual WHERE manual.owner_uid=p_owner AND manual.conversation_id=p_conversation
          AND manual.auto_suggestion_id IS NULL AND manual.status='accepted' AND manual.created_at>s.created_at)
      ORDER BY s.created_at DESC,s.id DESC LIMIT 1;
  END IF;
  -- Use accepted deliveries, including their actual product IDs, for followups.
  v_delivered:=ai_omni_task_state(p_owner,p_conversation);
  IF v_previous IS NOT NULL THEN
    IF coalesce(jsonb_array_length(v_delivered->'last_delivered_ids'),0)=0 THEN
      v_previous:=NULL;
    ELSE
      SELECT jsonb_agg(p.value ORDER BY p.n) INTO v_selected
        FROM jsonb_array_elements(v_previous->'products') WITH ORDINALITY p(value,n)
        WHERE (v_delivered->'last_delivered_ids') ? (p.value->>'id');
      IF v_selected IS NULL THEN v_previous:=NULL;
      ELSE v_previous:=jsonb_set(v_previous,'{products}',v_selected); END IF;
      v_selected:=NULL;
    END IF;
  END IF;
  IF v_previous IS NOT NULL THEN
    v_prev_terms:=omni_agent_terms(v_previous->>'stockQuery');
    SELECT coalesce(array_agg(t),'{}'::text[]) INTO v_new_terms FROM unnest(v_terms) t
      WHERE NOT EXISTS (SELECT 1 FROM unnest(v_prev_terms) p WHERE omni_agent_same_term(t,p));
    v_overlap:=EXISTS (SELECT 1 FROM unnest(v_terms) t CROSS JOIN unnest(v_prev_terms) p WHERE omni_agent_same_term(t,p));
    IF q ~ '\m(mas|otros|otras|otro|otra|siguiente|siguientes|continuar)\M'
      AND q !~ '\m(mas barato|mas barata|mas baratos|mas baratas|mas economico|mas economica|mas economicos|mas economicas)\M'
      AND (cardinality(v_terms)=0 OR v_overlap) THEN
      SELECT coalesce(array_agg(x::uuid),'{}'::uuid[]) INTO v_seen FROM jsonb_array_elements_text(v_delivered->'delivered_ids') x
        WHERE x ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
      v_more:=true;
      IF cardinality(v_new_terms)=0 THEN v_query:=v_previous->>'stockQuery';
      ELSE v_query:=left((v_previous->>'stockQuery')||' '||p_question,1500); END IF;
      q:=omni_agent_normalize(v_query);
    ELSE
      v_ref:=CASE
        WHEN q ~ '\m(primero|primera|primer)\M' THEN 0
        WHEN q ~ '\m(segundo|segunda)\M' THEN 1
        WHEN q ~ '\m(tercero|tercera|tercer)\M' THEN 2
        WHEN q ~ '\m(cuarto|cuarta)\M' THEN 3
        WHEN q ~ '\m(quinto|quinta)\M' THEN 4
        WHEN q ~ '\m(ultimo|ultima)\M' THEN jsonb_array_length(v_previous->'products')-1
        ELSE NULL END;
      IF v_ref IS NOT NULL AND (cardinality(v_terms)=0 OR v_overlap) THEN
        v_selected:=v_previous->'products'->v_ref;
        IF v_selected IS NULL THEN RETURN jsonb_build_object('answer','¿A cuál de las opciones te referís? Decime el nombre o el número.','products','[]'::jsonb,'stockQuery',v_previous->>'stockQuery','stockSeen',v_previous->'stockSeen'); END IF;
      ELSIF cardinality(v_terms)=0 AND q ~ '\m(mas barato|mas barata|mas baratos|mas baratas|mas economico|mas economica)\M' THEN
        v_query:=left((v_previous->>'stockQuery')||' barato',1500); q:=omni_agent_normalize(v_query);
      ELSIF cardinality(v_terms)=0 AND q ~ '\m(ese|esa|eso|este|esta|esto|anterior|mismo|misma|cuanto sale|cuanto cuesta|precio)\M' THEN
        IF jsonb_array_length(v_previous->'products')=1 THEN v_selected:=v_previous->'products'->0;
        ELSE
          RETURN jsonb_build_object('answer','¿A cuál de las opciones te referís? Podés decirme el nombre o el número de la opción.',
            'products','[]'::jsonb,'stockQuery',v_previous->>'stockQuery','stockSeen',v_previous->'stockSeen');
        END IF;
      ELSIF cardinality(v_terms)>0 AND NOT v_overlap AND q ~ '\m(azul|azules|rojo|roja|rojos|rojas|negro|negra|negros|negras|blanco|blanca|blancos|blancas|verde|verdes|rosa|rosas|amarillo|amarilla|amarillos|amarillas|gris|grises|violeta|violetas)\M'
        AND cardinality(v_terms)<=2 AND q ~ '\m(y|en|el|la|tenes|tienen|hay)\M' THEN
        v_query:=left(regexp_replace(v_previous->>'stockQuery','\m(azul|azules|rojo|roja|rojos|rojas|negro|negra|negros|negras|blanco|blanca|blancos|blancas|verde|verdes|rosa|rosas|amarillo|amarilla|amarillos|amarillas|gris|grises|violeta|violetas)\M','','gi')||' '||p_question,1500);
        q:=omni_agent_normalize(v_query);
      END IF;
      IF v_selected IS NOT NULL AND coalesce(v_selected->>'id','') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_only:=ARRAY[(v_selected->>'id')::uuid]; v_query:=v_previous->>'stockQuery'; q:=omni_agent_normalize(v_query);
      END IF;
    END IF;
  END IF;
  IF q ~ '^(todos|todas) ' THEN v_query:='quiero '||v_query; q:=omni_agent_normalize(v_query); END IF;
  v_color_pattern:=CASE
    WHEN q ~ '\m(azul|azules)\M' THEN '\m(azul|azules)\M'
    WHEN q ~ '\m(rojo|roja|rojos|rojas)\M' THEN '\m(rojo|roja|rojos|rojas)\M'
    WHEN q ~ '\m(negro|negra|negros|negras)\M' THEN '\m(negro|negra|negros|negras)\M'
    WHEN q ~ '\m(blanco|blanca|blancos|blancas)\M' THEN '\m(blanco|blanca|blancos|blancas)\M'
    WHEN q ~ '\m(verde|verdes)\M' THEN '\m(verde|verdes)\M'
    WHEN q ~ '\m(rosa|rosas)\M' THEN '\m(rosa|rosas)\M'
    WHEN q ~ '\m(amarillo|amarilla|amarillos|amarillas)\M' THEN '\m(amarillo|amarilla|amarillos|amarillas)\M'
    WHEN q ~ '\m(gris|grises)\M' THEN '\m(gris|grises)\M'
    WHEN q ~ '\m(violeta|violetas)\M' THEN '\m(violeta|violetas)\M' END;
  IF NOT v_more AND cardinality(v_only)=0 THEN
    FOR f IN SELECT value FROM jsonb_array_elements(cfg.agent_faq) LOOP
      IF q=omni_agent_normalize(f->>'question') THEN
        RETURN jsonb_build_object('answer',f->>'answer','products','[]'::jsonb);
      END IF;
    END LOOP;
  END IF;
  -- Policy, delivery and order questions need the knowledge path even if they mention a product.
  IF omni_agent_normalize(p_question) ~ '\m(garantia|garantias|envio|envios|entrega|entregas|devolucion|devoluciones|cambio|cambios|pedido|pedidos|factura|facturas|pago|pagos|horario|horarios|abren|cierran|direccion|sucursal|sucursales)\M' THEN RETURN NULL; END IF;
  IF NOT cfg.agent_full_stock OR q !~ '\m(necesito|busco|quiero|tenes|tienen|hay|venden|precio|precios|cuanto|cuesta|cuestan|sale|salen|barato|barata|baratos|baratas|economico|economica|disponible|disponibles|stock|opciones|foto|fotos|imagen|imagenes|mostrame|mostrar|mostra|ver)\M'
    THEN RETURN NULL; END IF;
  is_cheap := q ~ '\m(barato|barata|baratos|baratas|economico|economica|menor precio)\M';
  WITH terms AS (
    SELECT unnest(omni_agent_terms(q)) AS w
  ), scored AS (
    SELECT p.*, (SELECT count(*) FROM terms t WHERE EXISTS (
      SELECT 1 FROM regexp_split_to_table(omni_agent_normalize(coalesce(p.name,'')||' '||coalesce(p.category,'')),' +') pw
      WHERE pw=t.w OR pw||'s'=t.w OR pw||'es'=t.w OR t.w||'s'=pw OR t.w||'es'=pw
    )) AS score,
    NOT EXISTS (SELECT 1 FROM terms t WHERE t.w ~ '[a-z].*[0-9]|[0-9].*[a-z]' AND NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(omni_agent_normalize(coalesce(p.name,'')),' +') pw WHERE pw=t.w
    )) AS model_ok
    FROM products p WHERE p.user_id=p_owner AND p.stock>0 AND NOT coalesce(p.catalog_only,false)
      AND p.sale_price>0 AND p.name IS NOT NULL AND NOT (p.id=ANY(v_seen))
      AND (cardinality(v_only)=0 OR p.id=ANY(v_only))
      AND (v_color_pattern IS NULL OR omni_agent_normalize(coalesce(p.name,'')||' '||coalesce(p.description,'')) ~ v_color_pattern)
  ), chosen AS (
    SELECT * FROM scored WHERE (score>0 OR cardinality(v_only)>0) AND model_ok
    ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id LIMIT (greatest(1,least(cfg.agent_photo_batch_size,12))+1)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',left(name,140),'price',sale_price,
    'availability','in_stock','imageUrl',(
      SELECT u FROM unnest(array_prepend(image_url,coalesce(images,'{}'::text[]))) WITH ORDINALITY AS im(u,n)
      WHERE u ~ '^https://[a-z0-9-]+\.supabase\.co/storage/v1/object/public/' AND length(u)<=1500 ORDER BY n LIMIT 1
    )) ORDER BY score DESC,CASE WHEN is_cheap THEN sale_price END ASC NULLS LAST,name,id),'[]'::jsonb)
    INTO products FROM chosen;
  IF jsonb_array_length(products)=0 THEN
    IF cardinality(v_only)>0 THEN RETURN jsonb_build_object('answer','Esa opción ya no está disponible. ¿Querés que busque alternativas?','products','[]'::jsonb,'stockQuery',v_query,'stockSeen',coalesce(v_previous->'stockSeen','[]'::jsonb)); END IF;
    IF v_more THEN RETURN jsonb_build_object('answer','Ya te mostré todas las opciones disponibles para esa búsqueda. ¿Querés buscar otro producto?',
      'products','[]'::jsonb,'stockQuery',v_query,'stockSeen',to_jsonb(v_seen)); END IF;
    RETURN NULL;
  END IF;
  v_has_more:=jsonb_array_length(products)>greatest(1,least(cfg.agent_photo_batch_size,12));
  WHILE jsonb_array_length(products)>greatest(1,least(cfg.agent_photo_batch_size,12)) LOOP
    products:=products-(jsonb_array_length(products)-1);
  END LOOP;
  LOOP
    SELECT 'Te puedo ofrecer estas opciones:'||E'\n'||string_agg('• '||(v->>'name')||' · $ '||
      omni_agent_price((v->>'price')::numeric)||' (disponible)',E'\n' ORDER BY n)||
      CASE WHEN v_has_more THEN E'\nSi queres otras opciones, decime que tipo de producto buscas.' ELSE '' END
      INTO answer FROM jsonb_array_elements(products) WITH ORDINALITY a(v,n);
    EXIT WHEN length(answer)<=990 OR jsonb_array_length(products)<=1;
    v_has_more:=true;
    products:=products-(jsonb_array_length(products)-1);
  END LOOP;
  RETURN jsonb_build_object('answer',left(answer,1000),'products',products,'stockQuery',v_query,
    'stockSeen',CASE WHEN cardinality(v_only)>0 THEN coalesce(v_previous->'stockSeen','[]'::jsonb) ELSE to_jsonb(v_seen)||coalesce((SELECT jsonb_agg(v->>'id') FROM jsonb_array_elements(products) v),'[]'::jsonb) END);
END $function$;
REVOKE ALL ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_stock_page(uuid,text,uuid) TO service_role;

-- Roll out the new attention path per business. Pausing never falls back
-- to the legacy responder after a business has opted in.
CREATE TABLE public.ai_unified_attention (
  owner_uid uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ai_unified_attention ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_unified_attention FROM PUBLIC,anon,authenticated;
GRANT SELECT ON ai_unified_attention TO service_role;
CREATE FUNCTION public.ai_unified_attention_manage(p_enabled boolean DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); mode text;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF p_enabled IS NOT NULL THEN
    IF EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=own AND enabled=p_enabled)
      THEN RETURN CASE WHEN p_enabled THEN 'enabled' ELSE 'paused' END; END IF;
    INSERT INTO ai_unified_attention(owner_uid,enabled) VALUES(own,p_enabled)
      ON CONFLICT(owner_uid) DO UPDATE SET enabled=excluded.enabled,updated_at=now();
    UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
      WHERE owner_uid=own AND status IN ('pending','processing','ready');
    UPDATE omni_outbox SET status='cancelled',error_code='attention_mode_changed'
      WHERE owner_uid=own AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
    IF NOT p_enabled THEN
      UPDATE omni_settings SET suggestions_enabled=false,auto_reply_enabled=false WHERE owner_uid=own;
    END IF;
  END IF;
  SELECT CASE WHEN enabled THEN 'enabled' ELSE 'paused' END INTO mode FROM ai_unified_attention WHERE owner_uid=own;
  RETURN coalesce(mode,'legacy');
END $$;
REVOKE ALL ON FUNCTION ai_unified_attention_manage(boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_unified_attention_manage(boolean) TO authenticated;

CREATE FUNCTION public.omni_suggestion_context_legacy_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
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
REVOKE ALL ON FUNCTION public.omni_suggestion_context_legacy_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_context_legacy_v2(uuid,uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.omni_agent_apply_fast()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text; result jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=NEW.owner_uid) THEN RETURN NEW; END IF;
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

CREATE OR REPLACE FUNCTION public.omni_suggestion_context_v2(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE s omni_suggestions%ROWTYPE; c omni_conversations%ROWTYPE; q text; v_embedding extensions.vector;
  v_sources jsonb:='[]'; v_products jsonb:='[]'; v_rules jsonb; v_stock jsonb;
  v_question text; v_budget numeric; v_amount text; v_seen jsonb:='[]'; v_previous_query text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Worker inválido'; END IF;
  IF NOT EXISTS(SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND suggestions_enabled) THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner) THEN
    RETURN omni_suggestion_context_legacy_v2(p_owner,p_worker,p_id,p_payload);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM ai_unified_attention WHERE owner_uid=p_owner AND enabled) THEN RETURN NULL; END IF;
  IF coalesce(p_payload->>'unified_protocol','')<>'1' THEN RAISE EXCEPTION 'Bridge incompatible'; END IF;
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
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'document_id',m.document_id,'version_id',m.version_id,'title',m.title,
      'section_path',m.section_path,'content',left(m.content,1200)) ORDER BY m.score DESC),'[]')
    INTO v_sources FROM (
      SELECT x.* FROM knowledge_match_chunks(p_owner,v_embedding,q,5,
        jsonb_build_object('document_ids',coalesce((
          SELECT jsonb_agg(g.document_id::text) FROM ai_document_source_grants g
          JOIN knowledge_documents d ON d.user_id=g.owner_uid AND d.id=g.document_id
          WHERE g.owner_uid=p_owner AND g.destination='atencion'
            AND d.status='published' AND d.rag_enabled AND d.index_status='ready'
            AND d.published_version_id=g.version_id AND d.indexed_version_id=g.version_id
        ),'[]'::jsonb)),p_payload->>'model') x
      WHERE (x.text_rank > 0 OR coalesce(x.similarity,0) >= 0.35)
        AND EXISTS (SELECT 1 FROM ai_document_source_grants g
          WHERE g.owner_uid=p_owner AND g.document_id=x.document_id
            AND g.version_id=x.version_id AND g.destination='atencion')
      ORDER BY x.score DESC LIMIT 3
    ) m;
    IF EXISTS (SELECT 1 FROM omni_settings WHERE owner_uid=p_owner AND agent_full_stock) THEN
      v_question:=coalesce(nullif(left(p_payload->>'original_question',1500),''),q);
      v_stock:=ai_omni_stock_page(p_owner,v_question,c.id);
      SELECT s2.sources->'stockSeen',s2.sources->>'stockQuery' INTO v_seen,v_previous_query FROM omni_suggestions s2 JOIN omni_outbox o
        ON o.owner_uid=s2.owner_uid AND o.auto_suggestion_id=s2.id AND o.request_key=s2.id AND o.status='accepted'
        WHERE s2.owner_uid=p_owner AND s2.conversation_id=c.id AND s2.created_at>now()-interval '24 hours'
          AND jsonb_typeof(s2.sources->'stockSeen')='array'
        ORDER BY s2.created_at DESC,s2.id DESC LIMIT 1;
      v_seen:=coalesce(v_seen,'[]'::jsonb);
      IF v_previous_query IS DISTINCT FROM v_stock->>'stockQuery' THEN v_seen:='[]'::jsonb; END IF;
      v_amount:=substring(lower(coalesce(v_stock->>'stockQuery',v_question))
        FROM '(?:hasta|presupuesto de|presupuesto|menos de|m[aá]ximo) *[$]? *([0-9][0-9.,]*)');
      IF v_amount IS NOT NULL AND length(v_amount)<=15 THEN
        v_budget:=regexp_replace(v_amount,'[^0-9]','','g')::numeric;
      END IF;
      SELECT coalesce(jsonb_agg(e.value||jsonb_build_object('category',left(coalesce(p.category,''),100),
        'description',left(coalesce(p.description,''),600)) ORDER BY e.ordinality),'[]')
        INTO v_products FROM jsonb_array_elements(coalesce(v_stock->'products','[]')) WITH ORDINALITY e(value,ordinality)
        JOIN products p ON p.user_id=p_owner AND p.id=(e.value->>'id')::uuid
        WHERE p.stock>0 AND NOT coalesce(p.catalog_only,false) AND (v_budget IS NULL OR p.sale_price<=v_budget);
      v_seen:=v_seen||coalesce((SELECT jsonb_agg(e.value->>'id') FROM jsonb_array_elements(v_products) e
        WHERE NOT v_seen ? (e.value->>'id')),'[]'::jsonb);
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
    UPDATE omni_suggestions SET sources = jsonb_build_object('documents',v_sources,'products',v_products,
      'stockQuery',v_stock->>'stockQuery','stockSeen',v_seen,
      'teaching_versions',coalesce((SELECT jsonb_agg(jsonb_build_object('teaching_id',a.teaching_id,
        'version_id',a.version_id) ORDER BY a.teaching_id) FROM ai_teaching_assignments a
        WHERE a.owner_uid=p_owner AND a.destination='atencion'),'[]'::jsonb)),
      lease_until = now() + interval '20 minutes' WHERE id = s.id;
    v_rules:=ai_teaching_rules(p_owner,'atencion');
    RETURN jsonb_build_object('sources',v_sources,'products',v_products,'rules',v_rules,
      'task_state',coalesce(ai_omni_task_state(p_owner,c.id),'{}'::jsonb)
        || CASE WHEN v_stock->>'answer' IS NOT NULL THEN jsonb_build_object('search_notice',v_stock->>'answer') ELSE '{}'::jsonb END);

END $$;

-- A restored rule is a new proposal and requires approval.
ALTER TABLE public.omni_agent_training_turns ADD COLUMN restored_from_id uuid
  REFERENCES public.omni_agent_training_turns(id);
CREATE UNIQUE INDEX omni_training_pending_restore ON public.omni_agent_training_turns(owner_uid,restored_from_id)
  WHERE restored_from_id IS NOT NULL AND status='proposed';

-- Keep approved training turns as the canonical legacy rule records.
CREATE OR REPLACE FUNCTION public.omni_training_manage(p_action text,p_text text DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); t omni_agent_training_turns%ROWTYPE; result jsonb; current_id uuid; prior_destinations text[];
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
  ELSIF p_action='restore' THEN
    SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_id AND status='superseded' FOR UPDATE;
    IF NOT FOUND OR t.proposal IS NULL THEN RAISE EXCEPTION 'Enseñanza inválida'; END IF;
    IF NOT EXISTS(SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=own AND restored_from_id=t.id AND status='proposed') THEN
      WITH RECURSIVE chain AS (
        SELECT id,status,ARRAY[id] AS path FROM omni_agent_training_turns WHERE owner_uid=own AND id=t.id
        UNION ALL
        SELECT n.id,n.status,c.path||n.id FROM omni_agent_training_turns n JOIN chain c ON n.replaces_id=c.id
        WHERE n.owner_uid=own AND NOT n.id=ANY(c.path)
      ) SELECT id INTO current_id FROM chain WHERE status='approved' LIMIT 1;
      INSERT INTO omni_agent_training_turns(owner_uid,instruction,proposal,reply,status,replaces_id,restored_from_id)
        VALUES(own,'Restaurar enseñanza anterior',t.proposal,'Revisá la versión antes de aplicarla.','proposed',current_id,t.id);
    END IF;
  ELSIF p_action IN ('approve','reject','archive') THEN
    SELECT * INTO t FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Enseñanza inválida'; END IF;
    IF p_action='approve' AND t.status='approved' THEN NULL;
    ELSIF p_action='approve' THEN
      IF t.status <> 'proposed' OR t.proposal IS NULL THEN RAISE EXCEPTION 'Propuesta inválida'; END IF;
      IF t.replaces_id IS NOT NULL THEN
        SELECT array_agg(destination) INTO prior_destinations FROM ai_teaching_assignments
          WHERE owner_uid=own AND version_id=t.replaces_id;
        UPDATE omni_agent_training_turns SET status='superseded',updated_at=now()
          WHERE owner_uid=own AND id=t.replaces_id AND status='approved';
        IF NOT FOUND THEN RAISE EXCEPTION 'La enseñanza a corregir cambió'; END IF;
      END IF;
      UPDATE omni_agent_training_turns SET status='approved',updated_at=now() WHERE id=t.id;
      -- Preserve the previously approved audience scope for a reviewed text replacement.
      INSERT INTO ai_teaching_assignments(owner_uid,teaching_id,version_id,destination)
        SELECT own,v.teaching_id,t.id,destination FROM ai_teaching_versions v
          CROSS JOIN unnest(coalesce(prior_destinations,'{}'::text[])) destination
        WHERE v.owner_uid=own AND v.id=t.id
        ON CONFLICT(owner_uid,teaching_id,destination) DO UPDATE SET version_id=EXCLUDED.version_id;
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
-- A change in the active policy makes previously generated suggestions stale.
CREATE FUNCTION public.ai_training_invalidate_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid;
BEGIN
  IF TG_OP='UPDATE' AND (OLD.status='approved')=(NEW.status='approved')
    AND OLD.proposal IS NOT DISTINCT FROM NEW.proposal THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' AND NEW.status<>'approved' THEN RETURN NEW; END IF;
  IF TG_OP='DELETE' AND OLD.status<>'approved' THEN RETURN OLD; END IF;
  IF TG_OP='DELETE' THEN own:=OLD.owner_uid; ELSE own:=NEW.owner_uid; END IF;
  UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
    WHERE owner_uid=own AND status IN ('pending','processing','ready');
  UPDATE omni_outbox SET status='cancelled',error_code='training_changed'
    WHERE owner_uid=own AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_training_invalidate_work AFTER INSERT OR UPDATE OF status,proposal OR DELETE
  ON public.omni_agent_training_turns FOR EACH ROW EXECUTE FUNCTION public.ai_training_invalidate_work();
REVOKE ALL ON FUNCTION public.ai_training_invalidate_work() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.ai_training_proposal_edit(p_id uuid,p_expected text,p_proposal text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin');
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  IF length(btrim(coalesce(p_proposal,''))) NOT BETWEEN 2 AND 1200 THEN RAISE EXCEPTION 'Propuesta inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(own::text,771));
  UPDATE omni_agent_training_turns SET proposal=btrim(p_proposal),updated_at=now()
    WHERE owner_uid=own AND id=p_id AND status='proposed' AND proposal=p_expected;
  IF NOT FOUND THEN RAISE EXCEPTION 'La propuesta cambió. Recargá antes de editar.'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.ai_training_proposal_edit(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ai_training_proposal_edit(uuid,text,text) TO authenticated;

-- Drafts are private to the owner and survive navigation and device changes.
CREATE TABLE public.ai_training_drafts (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  scope text NOT NULL, body text NOT NULL DEFAULT '' CHECK(length(body)<=1200),
  replace_id uuid, revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,scope)
);
ALTER TABLE ai_training_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_training_drafts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai_training_drafts TO service_role;
CREATE FUNCTION public.ai_training_draft_manage(p_source uuid DEFAULT NULL,p_text text DEFAULT NULL,
  p_replace uuid DEFAULT NULL,p_revision integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for('admin'); k text:=coalesce(p_source::text,'general'); d ai_training_drafts%ROWTYPE;
BEGIN
  IF own IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  IF p_source IS NOT NULL AND NOT EXISTS(SELECT 1 FROM omni_suggestions WHERE owner_uid=own AND id=p_source)
    THEN RAISE EXCEPTION 'Sugerencia inválida'; END IF;
  IF p_revision IS NOT NULL THEN
    IF p_text IS NULL OR length(p_text)>1200 OR (p_replace IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM omni_agent_training_turns WHERE owner_uid=own AND id=p_replace AND status='approved'))
      THEN RAISE EXCEPTION 'Borrador inválido'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(own::text,773));
    SELECT * INTO d FROM ai_training_drafts WHERE owner_uid=own AND scope=k FOR UPDATE;
    IF coalesce(d.revision,0)<>p_revision THEN RAISE EXCEPTION 'El borrador cambió en otro dispositivo'; END IF;
    INSERT INTO ai_training_drafts(owner_uid,scope,body,replace_id) VALUES(own,k,p_text,p_replace)
      ON CONFLICT(owner_uid,scope) DO UPDATE SET body=excluded.body,replace_id=excluded.replace_id,
        revision=ai_training_drafts.revision+1,updated_at=now() RETURNING * INTO d;
  ELSE
    SELECT * INTO d FROM ai_training_drafts WHERE owner_uid=own AND scope=k;
  END IF;
  RETURN jsonb_build_object('text',coalesce(d.body,''),'replace_id',d.replace_id,'revision',coalesce(d.revision,0));
END $$;
REVOKE ALL ON FUNCTION ai_training_draft_manage(uuid,text,uuid,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ai_training_draft_manage(uuid,text,uuid,integer) TO authenticated;
REVOKE ALL ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

-- Apply the platform suspension guard to newly introduced tenant tables.
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_document_source_grants
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_teaching_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_teaching_assignments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_unified_attention
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ai_training_drafts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes('owner_uid');
COMMIT;
