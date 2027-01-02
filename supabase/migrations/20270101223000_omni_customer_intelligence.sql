-- Private customer intelligence. See docs/ai/OMNI_CUSTOMER_MEMORY.md.
BEGIN;

-- Reuse the existing opt-in policy, notes and conversation memory.
ALTER TABLE public.omni_notes
  ADD COLUMN origin text NOT NULL DEFAULT 'operator' CHECK (origin IN ('operator','ai')),
  ADD COLUMN model_id text CHECK (model_id IS NULL OR model_id='gpt-6-luna'),
  ADD COLUMN category text NOT NULL DEFAULT 'general' CHECK (category IN ('general','preferencia','consulta','reclamo','compromiso','seguimiento','entrega')),
  ADD COLUMN verification text NOT NULL DEFAULT 'confirmed' CHECK (verification IN ('confirmed','unverified')),
  ADD COLUMN source_message_id uuid REFERENCES public.omni_messages(id) ON DELETE SET NULL,
  ADD COLUMN pinned boolean NOT NULL DEFAULT false,
  ADD COLUMN resolved boolean NOT NULL DEFAULT false,
  ADD COLUMN protected boolean NOT NULL DEFAULT false,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN edited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX omni_ai_note_fingerprint ON public.omni_notes
  (owner_uid,conversation_id,category,md5(lower(regexp_replace(btrim(body),'[[:space:]]+',' ','g'))))
  WHERE origin='ai';

ALTER TABLE public.omni_conversation_memory
  ADD COLUMN client_brief jsonb,
  ADD COLUMN brief_updated_at timestamptz,
  ADD COLUMN brief_protected boolean NOT NULL DEFAULT false;

CREATE TABLE public.ai_customer_facts (
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key IN ('name','address','locality','province','delivery','delivery_hours','product_preference','customer_type','interest')),
  value text NOT NULL CHECK (length(btrim(value)) BETWEEN 1 AND 240),
  verification text NOT NULL CHECK (verification IN ('confirmed','unverified')),
  source_message_id uuid REFERENCES public.omni_messages(id) ON DELETE CASCADE,
  source_conversation_id uuid,
  origin text NOT NULL CHECK (origin IN ('ai','operator')),
  protected boolean NOT NULL DEFAULT false,
  blocked boolean NOT NULL DEFAULT false,
  observed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_uid,customer_id,key),
  FOREIGN KEY (owner_uid,source_conversation_id) REFERENCES public.omni_conversations(owner_uid,id) ON DELETE CASCADE
);
CREATE TABLE public.omni_memory_jobs (
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  generation bigint NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','leased','idle','failed')),
  through_at timestamptz, through_id uuid,
  lease_token uuid, lease_generation bigint, lease_until timestamptz,
  lease_through_at timestamptz, lease_through_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_uid,conversation_id),
  FOREIGN KEY(owner_uid,conversation_id) REFERENCES public.omni_conversations(owner_uid,id) ON DELETE CASCADE
);
CREATE INDEX omni_memory_jobs_ready ON public.omni_memory_jobs(owner_uid,available_at) WHERE state IN ('pending','leased');
CREATE TABLE public.omni_memory_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid uuid NOT NULL,
  conversation_id uuid NOT NULL,
  entity text NOT NULL CHECK (entity IN ('note','fact','brief')),
  entity_key text NOT NULL,
  action text NOT NULL,
  actor_uid uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  origin text NOT NULL CHECK (origin IN ('ai','operator','system')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner_uid,conversation_id) REFERENCES public.omni_conversations(owner_uid,id) ON DELETE CASCADE
);
CREATE INDEX omni_memory_history_lookup ON public.omni_memory_history(owner_uid,conversation_id,created_at DESC);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ai_customer_facts','omni_memory_jobs','omni_memory_history'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role',t);
    EXECUTE format('CREATE TRIGGER suspension_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.prevent_suspended_business_writes(''owner_uid'')',t);
  END LOOP;
END $$;

-- Reject common secrets and financial identifiers. The model also receives
-- explicit instructions to omit sensitive data. Values require source evidence.
CREATE FUNCTION public.omni_memory_safe(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT p_text IS NOT NULL AND length(btrim(p_text)) BETWEEN 1 AND 1200
    AND p_text !~* '(password|contrase[ñn]a|c[oó]digo (de )?(seguridad|verificaci[oó]n)|token|api.?key|cvv|cbu|cvu|n[uú]mero de tarjeta|dni[ :#]|\m[0-9]{13,19}\M)'
$$;

CREATE FUNCTION public.omni_memory_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid; conv uuid; rebuild boolean:=false;
BEGIN
  IF TG_OP='DELETE' THEN own:=OLD.owner_uid;conv:=OLD.conversation_id;rebuild:=true;
  ELSE own:=NEW.owner_uid;conv:=NEW.conversation_id;
    IF TG_OP='UPDATE' THEN
      IF (OLD.body,OLD.direction,OLD.occurred_at,OLD.status IN ('received','sent','delivered','read')) IS NOT DISTINCT FROM
         (NEW.body,NEW.direction,NEW.occurred_at,NEW.status IN ('received','sent','delivered','read')) THEN RETURN NEW; END IF;
      rebuild:=true;
    END IF;
  END IF;
  -- Parent deletion may already be cascading.
  IF NOT EXISTS(SELECT 1 FROM omni_conversations WHERE owner_uid=own AND id=conv) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
  END IF;
  IF rebuild THEN
    IF TG_OP='DELETE' THEN
      DELETE FROM ai_customer_facts WHERE owner_uid=own AND source_message_id=OLD.id AND origin='ai' AND NOT protected;
      DELETE FROM omni_notes WHERE owner_uid=own AND source_message_id=OLD.id AND origin='ai' AND NOT protected;
    ELSE
      DELETE FROM ai_customer_facts WHERE owner_uid=own AND source_message_id=NEW.id AND origin='ai' AND NOT protected;
      DELETE FROM omni_notes WHERE owner_uid=own AND source_message_id=NEW.id AND origin='ai' AND NOT protected;
    END IF;
    UPDATE omni_conversation_memory SET client_brief=NULL,brief_updated_at=NULL
      WHERE owner_uid=own AND conversation_id=conv AND NOT brief_protected;
  END IF;
  IF EXISTS(SELECT 1 FROM ai_customer_memory_policy WHERE owner_uid=own AND enabled) THEN
    INSERT INTO omni_memory_jobs(owner_uid,conversation_id) VALUES(own,conv)
    ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET
      generation=omni_memory_jobs.generation+1,state='pending',attempts=0,available_at=now(),
      through_at=CASE WHEN rebuild THEN NULL ELSE omni_memory_jobs.through_at END,
      through_id=CASE WHEN rebuild THEN NULL ELSE omni_memory_jobs.through_id END,
      lease_token=NULL,lease_until=NULL,updated_at=now();
    -- Late arrivals must be reconsidered even after the cursor has advanced.
    IF TG_OP='INSERT' THEN
      UPDATE omni_memory_jobs SET through_at=NULL,through_id=NULL
        WHERE owner_uid=own AND conversation_id=conv AND (NEW.occurred_at,NEW.id)<=(through_at,through_id);
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER omni_memory_enqueue AFTER INSERT OR UPDATE OF body,direction,occurred_at,status OR DELETE
  ON public.omni_messages FOR EACH ROW EXECUTE FUNCTION public.omni_memory_enqueue();

CREATE FUNCTION public.omni_memory_source_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  DELETE FROM omni_notes WHERE owner_uid=OLD.owner_uid AND source_message_id=OLD.id AND origin='ai' AND NOT protected;
  RETURN OLD;
END $$;
CREATE TRIGGER omni_memory_source_delete BEFORE DELETE ON public.omni_messages
  FOR EACH ROW EXECUTE FUNCTION public.omni_memory_source_delete();

-- A link change must never transfer facts between CRM records.
CREATE FUNCTION public.omni_memory_link_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF OLD.customer_id IS DISTINCT FROM NEW.customer_id THEN
    DELETE FROM ai_customer_facts WHERE owner_uid=NEW.owner_uid AND source_conversation_id=NEW.id AND origin='ai' AND NOT protected;
    IF EXISTS(SELECT 1 FROM ai_customer_memory_policy WHERE owner_uid=NEW.owner_uid AND enabled) THEN
      INSERT INTO omni_memory_jobs(owner_uid,conversation_id) VALUES(NEW.owner_uid,NEW.id)
        ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET generation=omni_memory_jobs.generation+1,state='pending',
          through_at=NULL,through_id=NULL,lease_token=NULL,lease_until=NULL,attempts=0,available_at=now(),updated_at=now();
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_memory_link_changed AFTER UPDATE OF customer_id ON public.omni_conversations
  FOR EACH ROW EXECUTE FUNCTION public.omni_memory_link_changed();

CREATE FUNCTION public.omni_memory_worker(p_action text,p_owner uuid,p_worker uuid,p_conversation uuid DEFAULT NULL,
  p_token uuid DEFAULT NULL,p_result jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j omni_memory_jobs%ROWTYPE; c omni_conversations%ROWTYPE; batch jsonb; lastmsg jsonb; prior jsonb;
  f jsonb; n jsonb; m omni_messages%ROWTYPE; cust uuid; k text; v text; q text; v_verification text;
  brief jsonb; brief_text text; note_id uuid; existing omni_notes%ROWTYPE; stored integer; token uuid;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  IF NOT EXISTS(SELECT 1 FROM ai_customer_memory_policy WHERE owner_uid=p_owner AND enabled) THEN RETURN NULL; END IF;
  IF p_action='claim' THEN
    SELECT * INTO j FROM omni_memory_jobs WHERE owner_uid=p_owner AND available_at<=now()
      AND (state='pending' OR (state='leased' AND lease_until<now()))
      ORDER BY available_at,conversation_id FOR UPDATE SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO c FROM omni_conversations WHERE owner_uid=p_owner AND id=j.conversation_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.occurred_at,x.id),'[]') INTO batch FROM (
      SELECT id,direction,left(body,2000) AS body,occurred_at FROM omni_messages
      WHERE owner_uid=p_owner AND conversation_id=c.id AND status IN ('received','sent','delivered','read')
        AND nullif(btrim(body),'') IS NOT NULL AND (j.through_id IS NULL OR (occurred_at,id)>(j.through_at,j.through_id))
      ORDER BY CASE WHEN j.through_id IS NULL THEN occurred_at END DESC,
        CASE WHEN j.through_id IS NULL THEN id END DESC,
        CASE WHEN j.through_id IS NOT NULL THEN occurred_at END ASC,
        CASE WHEN j.through_id IS NOT NULL THEN id END ASC LIMIT 24
    ) x;
    IF jsonb_array_length(batch)=0 THEN
      UPDATE omni_memory_jobs SET state='idle',lease_token=NULL,lease_until=NULL WHERE owner_uid=p_owner AND conversation_id=c.id;
      RETURN NULL;
    END IF;
    lastmsg:=batch->-1; token:=gen_random_uuid();
    UPDATE omni_memory_jobs SET state='leased',lease_token=token,lease_generation=generation,
      lease_until=now()+interval '5 minutes',lease_through_at=(lastmsg->>'occurred_at')::timestamptz,
      lease_through_id=(lastmsg->>'id')::uuid WHERE owner_uid=p_owner AND conversation_id=c.id;
    SELECT client_brief INTO prior FROM omni_conversation_memory WHERE owner_uid=p_owner AND conversation_id=c.id;
    SELECT c.customer_id INTO cust WHERE EXISTS (
      SELECT 1 FROM customers u JOIN omni_crm_proposals p ON p.owner_uid=p_owner AND p.result_id=u.id
      WHERE u.user_id=p_owner AND u.id=c.customer_id AND p.conversation_id=c.id AND p.kind='link'
        AND p.status='confirmed');
    RETURN jsonb_build_object('conversation_id',c.id,'token',token,'messages',batch,'brief',coalesce(prior,'{}'),
      'linked',cust IS NOT NULL,'facts',coalesce((SELECT jsonb_agg(jsonb_build_object('key',key,'value',value,
        'verification',verification,'protected',protected,'blocked',blocked)) FROM ai_customer_facts
        WHERE owner_uid=p_owner AND customer_id=cust),'[]'),
      'notes',coalesce((SELECT jsonb_agg(to_jsonb(y)) FROM (SELECT id,body,category,verification,pinned,resolved,protected
        FROM omni_notes WHERE owner_uid=p_owner AND conversation_id=c.id ORDER BY created_at DESC LIMIT 30) y),'[]'));
  END IF;
  IF p_action NOT IN ('write','fail','defer') OR p_conversation IS NULL OR p_token IS NULL THEN RAISE EXCEPTION 'Invalid action'; END IF;
  SELECT * INTO j FROM omni_memory_jobs WHERE owner_uid=p_owner AND conversation_id=p_conversation FOR UPDATE;
  IF NOT FOUND OR j.state<>'leased' OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=now()
    OR j.lease_generation<>j.generation THEN RETURN jsonb_build_object('stored',false); END IF;
  IF p_action='defer' THEN
    UPDATE omni_memory_jobs SET state='pending',available_at=now()+interval '15 seconds',
      lease_token=NULL,lease_until=NULL,updated_at=now() WHERE owner_uid=p_owner AND conversation_id=p_conversation;
    RETURN jsonb_build_object('stored',true);
  END IF;
  IF p_action='fail' THEN
    UPDATE omni_memory_jobs SET attempts=attempts+1,state=CASE WHEN attempts>=7 THEN 'failed' ELSE 'pending' END,
      available_at=now()+make_interval(secs=>least(900,15*(2^least(attempts,6))::integer)),
      lease_token=NULL,lease_until=NULL,updated_at=now() WHERE owner_uid=p_owner AND conversation_id=p_conversation;
    RETURN jsonb_build_object('stored',true);
  END IF;
  IF jsonb_typeof(p_result) IS DISTINCT FROM 'object' OR octet_length(p_result::text)>24000
    OR jsonb_typeof(p_result->'brief') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_result->'facts') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_result->'notes') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_result->'facts')>12 OR jsonb_array_length(p_result->'notes')>12
    THEN RAISE EXCEPTION 'Invalid result'; END IF;
  SELECT * INTO c FROM omni_conversations WHERE owner_uid=p_owner AND id=p_conversation;
  SELECT c.customer_id INTO cust WHERE EXISTS (
    SELECT 1 FROM customers u JOIN omni_crm_proposals p ON p.owner_uid=p_owner AND p.result_id=u.id
    WHERE u.user_id=p_owner AND u.id=c.customer_id AND p.conversation_id=c.id AND p.kind='link' AND p.status='confirmed');
  brief:=p_result->'brief';
  -- Brief fields are display-only and never become instructions or commercial evidence.
  IF jsonb_typeof(brief->'need') IS DISTINCT FROM 'string' OR jsonb_typeof(brief->'discussed') IS DISTINCT FROM 'string'
    OR jsonb_typeof(brief->'agreed') IS DISTINCT FROM 'string' OR jsonb_typeof(brief->'pending') IS DISTINCT FROM 'string'
    OR length(brief::text)>1800 OR NOT omni_memory_safe(brief->>'need')
    OR (length(coalesce(brief->>'discussed',''))>0 AND NOT omni_memory_safe(brief->>'discussed'))
    OR (length(coalesce(brief->>'agreed',''))>0 AND NOT omni_memory_safe(brief->>'agreed'))
    OR (length(coalesce(brief->>'pending',''))>0 AND NOT omni_memory_safe(brief->>'pending'))
    THEN RAISE EXCEPTION 'Invalid brief'; END IF;
  brief_text:=left(concat_ws(E'\n',brief->>'need',brief->>'discussed',brief->>'agreed',brief->>'pending'),3000);
  INSERT INTO omni_conversation_memory(owner_uid,conversation_id,summary,summarized_message_count,client_brief,brief_updated_at)
    VALUES(p_owner,c.id,'Memoria de conversación',0,jsonb_build_object('need',brief->>'need','discussed',brief->>'discussed',
      'agreed',brief->>'agreed','pending',brief->>'pending'),now())
  ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET client_brief=excluded.client_brief,brief_updated_at=now()
    WHERE NOT omni_conversation_memory.brief_protected;
  GET DIAGNOSTICS stored=ROW_COUNT;
  IF stored>0 THEN INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin)
    VALUES(p_owner,c.id,'brief',c.id::text,'update','ai'); END IF;
  FOR f IN SELECT value FROM jsonb_array_elements(p_result->'facts') LOOP
    k:=f->>'key';v:=btrim(f->>'value');q:=btrim(f->>'quote');v_verification:=f->>'verification';
    IF cust IS NULL OR k IS NULL OR k NOT IN ('name','address','locality','province','delivery','delivery_hours','product_preference','customer_type','interest')
      OR v_verification NOT IN ('confirmed','unverified') OR v_verification IS NULL OR length(v) NOT BETWEEN 1 AND 240
      OR NOT omni_memory_safe(v) OR length(q) NOT BETWEEN 1 AND 500 OR NOT omni_memory_safe(q)
      OR coalesce(f->>'message_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN CONTINUE; END IF;
    SELECT * INTO m FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=c.id
      AND id=(f->>'message_id')::uuid AND direction='incoming' AND status IN ('received','delivered','read')
      AND position(lower(q) in lower(body))>0 AND occurred_at<=j.lease_through_at;
    IF NOT FOUND THEN CONTINUE; END IF;
    -- Values must be literal evidence, except the two bounded customer classifications.
    IF k='customer_type' THEN
      IF v NOT IN ('minorista','revendedor') OR v_verification<>'confirmed' THEN CONTINUE; END IF;
    ELSIF position(lower(v) in lower(q))=0 THEN CONTINUE; END IF;
    INSERT INTO ai_customer_facts(owner_uid,customer_id,key,value,verification,source_message_id,source_conversation_id,origin,observed_at)
      VALUES(p_owner,cust,k,v,v_verification,m.id,c.id,'ai',m.occurred_at)
    ON CONFLICT(owner_uid,customer_id,key) DO UPDATE SET value=excluded.value,verification=excluded.verification,
      source_message_id=excluded.source_message_id,source_conversation_id=excluded.source_conversation_id,
      observed_at=excluded.observed_at,updated_at=now()
      WHERE NOT ai_customer_facts.protected AND NOT ai_customer_facts.blocked
        AND ai_customer_facts.observed_at<excluded.observed_at
        AND (excluded.verification='confirmed' OR ai_customer_facts.verification='unverified');
    GET DIAGNOSTICS stored=ROW_COUNT;
    IF stored>0 THEN INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin)
      VALUES(p_owner,c.id,'fact',k,'update','ai'); END IF;
  END LOOP;
  FOR n IN SELECT value FROM jsonb_array_elements(p_result->'notes') LOOP
    k:=n->>'category';v:=btrim(n->>'body');q:=btrim(n->>'quote');v_verification:=n->>'verification';
    IF k IS NULL OR k NOT IN ('general','preferencia','consulta','reclamo','compromiso','seguimiento','entrega')
      OR v_verification IS NULL OR v_verification NOT IN ('confirmed','unverified')
      OR NOT omni_memory_safe(v) OR length(v)>1000 OR NOT omni_memory_safe(q)
      OR coalesce(n->>'message_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN CONTINUE; END IF;
    SELECT * INTO m FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=c.id AND id=(n->>'message_id')::uuid
      AND status IN ('received','sent','delivered','read') AND position(lower(q) in lower(body))>0
      AND occurred_at<=j.lease_through_at;
    IF NOT FOUND THEN CONTINUE; END IF;
    note_id:=NULL;
    -- An operator's edit, deletion or pin is authoritative. AI never changes protected notes.
    IF EXISTS(SELECT 1 FROM omni_memory_history WHERE owner_uid=p_owner AND conversation_id=c.id
      AND entity='note' AND action IN ('delete','edit')
      AND entity_key='fingerprint:'||md5(lower(regexp_replace(btrim(v),'[[:space:]]+',' ','g')))) THEN CONTINUE; END IF;
    IF coalesce(n->>'existing_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT * INTO existing FROM omni_notes WHERE owner_uid=p_owner AND conversation_id=c.id
        AND id=(n->>'existing_id')::uuid AND origin='ai' AND NOT protected AND NOT resolved FOR UPDATE;
      IF FOUND AND NOT EXISTS(SELECT 1 FROM omni_notes WHERE owner_uid=p_owner AND conversation_id=c.id
        AND origin='ai' AND category=k AND lower(regexp_replace(btrim(body),'[[:space:]]+',' ','g'))=
          lower(regexp_replace(btrim(v),'[[:space:]]+',' ','g')) AND id<>existing.id) THEN
        UPDATE omni_notes SET body=v,category=k,verification=v_verification,source_message_id=m.id,updated_at=now(),
          resolved=(v_verification='confirmed' AND coalesce(n->'resolved'='true'::jsonb,false))
          WHERE id=existing.id RETURNING id INTO note_id;
      END IF;
    END IF;
    IF note_id IS NULL THEN
      INSERT INTO omni_notes(owner_uid,conversation_id,body,origin,model_id,category,verification,source_message_id)
        VALUES(p_owner,c.id,v,'ai','gpt-6-luna',k,v_verification,m.id) ON CONFLICT DO NOTHING RETURNING id INTO note_id;
    END IF;
    IF note_id IS NOT NULL THEN INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin)
      VALUES(p_owner,c.id,'note',note_id::text,'update','ai'); END IF;
  END LOOP;
  UPDATE omni_memory_jobs SET through_at=j.lease_through_at,through_id=j.lease_through_id,
    state=CASE WHEN EXISTS(SELECT 1 FROM omni_messages WHERE owner_uid=p_owner AND conversation_id=c.id
      AND status IN ('received','sent','delivered','read') AND nullif(btrim(body),'') IS NOT NULL
      AND (occurred_at,id)>(j.lease_through_at,j.lease_through_id)) THEN 'pending' ELSE 'idle' END,
    lease_token=NULL,lease_until=NULL,attempts=0,available_at=now(),updated_at=now()
    WHERE owner_uid=p_owner AND conversation_id=c.id;
  RETURN jsonb_build_object('stored',true);
END $$;

-- The answer path receives confirmed facts and the conversation brief only.
-- Internal notes and change history are never included.
CREATE FUNCTION public.omni_memory_answer_context(p_owner uuid,p_worker uuid,p_suggestion uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c omni_conversations%ROWTYPE; cust uuid; b jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM ai_bridge_devices WHERE id=p_worker AND user_id=p_owner AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Invalid worker'; END IF;
  SELECT x.* INTO c FROM omni_conversations x JOIN omni_suggestions s
    ON s.owner_uid=x.owner_uid AND s.conversation_id=x.id
    WHERE s.owner_uid=p_owner AND s.id=p_suggestion AND s.worker_id=p_worker AND s.status='processing'
      AND s.lease_until>now() AND x.control='suggest' AND x.version=s.version;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM ai_customer_memory_policy WHERE owner_uid=p_owner AND enabled) THEN RETURN '{}'::jsonb; END IF;
  SELECT c.customer_id INTO cust WHERE EXISTS(SELECT 1 FROM customers u JOIN omni_crm_proposals p
    ON p.owner_uid=p_owner AND p.result_id=u.id WHERE u.user_id=p_owner AND u.id=c.customer_id
      AND p.conversation_id=c.id AND p.kind='link' AND p.status='confirmed');
  SELECT client_brief INTO b FROM omni_conversation_memory WHERE owner_uid=p_owner AND conversation_id=c.id;
  RETURN jsonb_build_object('brief',coalesce(b,'{}'),'facts',coalesce((
    SELECT jsonb_agg(jsonb_build_object('key',key,'value',value,'observed_at',observed_at) ORDER BY key)
    FROM ai_customer_facts WHERE owner_uid=p_owner AND customer_id=cust AND verification='confirmed' AND NOT blocked
  ),'[]'));
END $$;

CREATE FUNCTION public.omni_memory_panel(p_action text,p_conversation uuid,p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own uuid:=omni_owner_for(CASE WHEN p_action IN ('read','source','customer_search') THEN 'read' ELSE 'write' END);
  actor uuid:=auth.uid(); c omni_conversations%ROWTYPE; cust uuid; n omni_notes%ROWTYPE;
  k text; v text; cat text; nid uuid; f ai_customer_facts%ROWTYPE; b jsonb; oldhash text;
BEGIN
  IF own IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Sin permiso'; END IF;
  PERFORM business_require_active(own);
  SELECT * INTO c FROM omni_conversations WHERE owner_uid=own AND id=p_conversation;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversación inexistente'; END IF;
  SELECT c.customer_id INTO cust WHERE EXISTS(SELECT 1 FROM customers u JOIN omni_crm_proposals p
    ON p.owner_uid=own AND p.result_id=u.id WHERE u.user_id=own AND u.id=c.customer_id
      AND p.conversation_id=c.id AND p.kind='link' AND p.status='confirmed');
  IF p_action='source' THEN
    IF coalesce(p_payload->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Referencia inválida'; END IF;
    RETURN (SELECT jsonb_build_object('body',m.body,'occurred_at',m.occurred_at,'direction',m.direction)
      FROM omni_messages m WHERE m.owner_uid=own AND m.id=(p_payload->>'id')::uuid AND m.status<>'deleted'
        AND (m.conversation_id=c.id OR (has_permission(actor,'clientes','read') AND EXISTS(
          SELECT 1 FROM ai_customer_facts f WHERE f.owner_uid=own AND f.customer_id=cust AND f.source_message_id=m.id))));
  END IF;
  IF p_action='customer_search' THEN
    IF NOT has_permission(actor,'clientes','read') THEN RAISE EXCEPTION 'Sin permiso'; END IF;
    RETURN coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT id,name FROM customers WHERE user_id=own AND length(btrim(coalesce(p_payload->>'query','')))>=2
        AND strpos(lower(name),lower(left(p_payload->>'query',100)))>0 ORDER BY name LIMIT 15
    ) x),'[]'::jsonb);
  END IF;
  IF p_action='read' THEN
    RETURN jsonb_build_object(
      'enabled',coalesce((SELECT enabled FROM ai_customer_memory_policy WHERE owner_uid=own),false),
      'linked',cust IS NOT NULL,
      'can_read_customer',has_permission(actor,'clientes','read'),
      'customer_name',CASE WHEN has_permission(actor,'clientes','read') THEN (SELECT name FROM customers WHERE id=cust AND user_id=own) END,
      'brief',coalesce((SELECT client_brief FROM omni_conversation_memory WHERE owner_uid=own AND conversation_id=c.id),'{}'),
      'brief_protected',coalesce((SELECT brief_protected FROM omni_conversation_memory WHERE owner_uid=own AND conversation_id=c.id),false),
      'facts',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.key) FROM (
        SELECT key,value,verification,origin,protected,blocked,observed_at,source_message_id FROM ai_customer_facts
        WHERE owner_uid=own AND customer_id=cust AND has_permission(actor,'clientes','read')) x),'[]'),
      'notes',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.pinned DESC,x.created_at DESC) FROM (
        SELECT id,body,origin,model_id,category,verification,source_message_id,pinned,resolved,protected,created_at,updated_at,actor_uid,edited_by
        FROM omni_notes WHERE owner_uid=own AND conversation_id=c.id ORDER BY pinned DESC,created_at DESC LIMIT 100) x),'[]'),
      'history',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC) FROM (
        SELECT entity,entity_key,action,origin,actor_uid,created_at FROM omni_memory_history
        WHERE owner_uid=own AND conversation_id=c.id ORDER BY created_at DESC LIMIT 50) x),'[]'),
      'job_state',(SELECT state FROM omni_memory_jobs WHERE owner_uid=own AND conversation_id=c.id));
  END IF;
  IF p_action='unlink' THEN
    IF NOT has_permission(actor,'clientes','read') THEN RAISE EXCEPTION 'Sin permiso'; END IF;
    UPDATE omni_conversations SET customer_id=NULL WHERE owner_uid=own AND id=c.id;
    INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin,actor_uid)
      VALUES(own,c.id,'fact','customer_link','unlink','operator',actor);
  ELSIF p_action='retry' THEN
    IF NOT EXISTS(SELECT 1 FROM ai_customer_memory_policy WHERE owner_uid=own AND enabled) THEN RAISE EXCEPTION 'Memoria desactivada'; END IF;
    INSERT INTO omni_memory_jobs(owner_uid,conversation_id) VALUES(own,c.id)
      ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET generation=omni_memory_jobs.generation+1,
        state='pending',through_at=NULL,through_id=NULL,lease_token=NULL,lease_until=NULL,attempts=0,available_at=now();
    RETURN '{"ok":true}';
  ELSIF p_action IN ('note_add','note_edit','note_delete') THEN
    IF p_action<>'note_add' THEN
      IF coalesce(p_payload->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Nota inválida'; END IF;
      SELECT * INTO n FROM omni_notes WHERE owner_uid=own AND conversation_id=c.id AND id=(p_payload->>'id')::uuid FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Nota inexistente'; END IF;
      oldhash:=md5(lower(regexp_replace(btrim(n.body),'[[:space:]]+',' ','g')));
    END IF;
    IF p_action='note_delete' THEN
      DELETE FROM omni_notes WHERE id=n.id AND owner_uid=own;
      INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin,actor_uid)
        VALUES(own,c.id,'note','fingerprint:'||oldhash,'delete','operator',actor);
    ELSE
      v:=btrim(p_payload->>'body'); cat:=coalesce(p_payload->>'category','general');
      IF NOT omni_memory_safe(v) OR length(v)>2000 OR cat NOT IN ('general','preferencia','consulta','reclamo','compromiso','seguimiento','entrega')
        OR coalesce(p_payload->>'verification','confirmed') NOT IN ('confirmed','unverified') THEN RAISE EXCEPTION 'Nota inválida'; END IF;
      IF p_action='note_add' THEN
        INSERT INTO omni_notes(owner_uid,conversation_id,actor_uid,body,category,verification,pinned,resolved,protected,edited_by)
          VALUES(own,c.id,actor,v,cat,coalesce(p_payload->>'verification','confirmed'),
            coalesce((p_payload->>'pinned')::boolean,false),coalesce((p_payload->>'resolved')::boolean,false),true,actor) RETURNING id INTO nid;
      ELSE
        UPDATE omni_notes SET body=v,category=cat,verification=coalesce(p_payload->>'verification','confirmed'),
          pinned=coalesce((p_payload->>'pinned')::boolean,pinned),resolved=coalesce((p_payload->>'resolved')::boolean,resolved),
          protected=true,edited_by=actor,updated_at=now() WHERE id=n.id RETURNING id INTO nid;
        IF n.origin='ai' AND oldhash<>md5(lower(regexp_replace(btrim(v),'[[:space:]]+',' ','g'))) THEN
          INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin,actor_uid)
            VALUES(own,c.id,'note','fingerprint:'||oldhash,'edit','operator',actor);
        END IF;
      END IF;
      INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin,actor_uid)
        VALUES(own,c.id,'note',nid::text,CASE WHEN p_action='note_add' THEN 'create' ELSE 'edit' END,'operator',actor);
    END IF;
  ELSIF p_action IN ('fact_set','fact_block','fact_allow') THEN
    k:=p_payload->>'key'; v:=btrim(p_payload->>'value');
    IF NOT has_permission(actor,'clientes','read') OR cust IS NULL OR NOT EXISTS(SELECT 1 FROM ai_customer_memory_policy WHERE owner_uid=own AND enabled)
      OR k IS NULL OR k NOT IN ('name','address','locality','province','delivery','delivery_hours','product_preference','customer_type','interest')
      THEN RAISE EXCEPTION 'Cliente o dato inválido'; END IF;
    IF p_action='fact_allow' THEN
      DELETE FROM ai_customer_facts WHERE owner_uid=own AND customer_id=cust AND key=k AND blocked;
      UPDATE ai_customer_facts SET protected=false,updated_at=now()
        WHERE owner_uid=own AND customer_id=cust AND key=k AND NOT blocked;
    ELSE
      IF p_action='fact_set' AND (NOT omni_memory_safe(v) OR length(v)>240
        OR (k='customer_type' AND v NOT IN ('minorista','revendedor'))) THEN RAISE EXCEPTION 'Dato inválido'; END IF;
      INSERT INTO ai_customer_facts(owner_uid,customer_id,key,value,verification,origin,protected,blocked,observed_at)
        VALUES(own,cust,k,CASE WHEN p_action='fact_block' THEN '[bloqueado]' ELSE v END,'confirmed','operator',true,p_action='fact_block',now())
        ON CONFLICT(owner_uid,customer_id,key) DO UPDATE SET value=excluded.value,verification='confirmed',origin='operator',
          protected=true,blocked=excluded.blocked,source_message_id=NULL,source_conversation_id=NULL,observed_at=now(),updated_at=now();
    END IF;
    INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin,actor_uid)
      VALUES(own,c.id,'fact',k,p_action,'operator',actor);
    -- Do not deliver a suggestion based on facts the operator just corrected.
    UPDATE omni_suggestions s SET status='invalid',worker_id=NULL,lease_until=NULL FROM omni_conversations x
      WHERE x.owner_uid=own AND (x.id=c.id OR x.customer_id=cust) AND s.owner_uid=own
        AND s.conversation_id=x.id AND s.status IN ('pending','processing','ready');
    UPDATE omni_outbox o SET status='cancelled',error_code='customer_memory_changed' FROM omni_conversations x
      WHERE x.owner_uid=own AND (x.id=c.id OR x.customer_id=cust) AND o.owner_uid=own
        AND o.conversation_id=x.id AND o.auto_suggestion_id IS NOT NULL AND o.status IN ('pending','retry');
  ELSIF p_action='brief_allow' THEN
    UPDATE omni_conversation_memory SET brief_protected=false WHERE owner_uid=own AND conversation_id=c.id;
    INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin,actor_uid)
      VALUES(own,c.id,'brief',c.id::text,'enable','operator',actor);
  ELSIF p_action='brief_set' THEN
    b:=p_payload->'brief';
    IF jsonb_typeof(b) IS DISTINCT FROM 'object' OR length(b::text)>1800 OR
      NOT omni_memory_safe(b->>'need') OR coalesce(jsonb_typeof(b->'discussed'),'')<>'string'
      OR coalesce(jsonb_typeof(b->'agreed'),'')<>'string' OR coalesce(jsonb_typeof(b->'pending'),'')<>'string'
      OR (length(b->>'discussed')>0 AND NOT omni_memory_safe(b->>'discussed'))
      OR (length(b->>'agreed')>0 AND NOT omni_memory_safe(b->>'agreed'))
      OR (length(b->>'pending')>0 AND NOT omni_memory_safe(b->>'pending')) THEN RAISE EXCEPTION 'Resumen inválido'; END IF;
    INSERT INTO omni_conversation_memory(owner_uid,conversation_id,summary,summarized_message_count,client_brief,brief_updated_at,brief_protected)
      VALUES(own,c.id,'Memoria de conversación',0,b,now(),true)
      ON CONFLICT(owner_uid,conversation_id) DO UPDATE SET client_brief=b,brief_updated_at=now(),brief_protected=true;
    INSERT INTO omni_memory_history(owner_uid,conversation_id,entity,entity_key,action,origin,actor_uid)
      VALUES(own,c.id,'brief',c.id::text,'edit','operator',actor);
  ELSE RAISE EXCEPTION 'Acción inválida'; END IF;
  IF p_action IN ('brief_set','brief_allow') THEN
    UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
      WHERE owner_uid=own AND conversation_id=c.id AND status IN ('pending','processing','ready');
    UPDATE omni_outbox SET status='cancelled',error_code='customer_memory_changed'
      WHERE owner_uid=own AND conversation_id=c.id AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  END IF;
  RETURN '{"ok":true}';
END $$;

CREATE FUNCTION public.omni_memory_policy_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT NEW.enabled THEN
    DELETE FROM ai_customer_facts WHERE owner_uid=NEW.owner_uid;
    DELETE FROM omni_memory_jobs WHERE owner_uid=NEW.owner_uid;
    UPDATE omni_conversation_memory SET client_brief=NULL,brief_updated_at=NULL,brief_protected=false
      WHERE owner_uid=NEW.owner_uid;
    UPDATE omni_suggestions SET status='invalid',worker_id=NULL,lease_until=NULL
      WHERE owner_uid=NEW.owner_uid AND status IN ('pending','processing','ready');
    UPDATE omni_outbox SET status='cancelled',error_code='customer_memory_changed'
      WHERE owner_uid=NEW.owner_uid AND auto_suggestion_id IS NOT NULL AND status IN ('pending','retry');
  ELSIF TG_OP='INSERT' OR OLD.enabled IS DISTINCT FROM true THEN
    INSERT INTO omni_memory_jobs(owner_uid,conversation_id)
      SELECT c.owner_uid,c.id FROM omni_conversations c WHERE c.owner_uid=NEW.owner_uid
      AND EXISTS(SELECT 1 FROM omni_messages m WHERE m.owner_uid=c.owner_uid AND m.conversation_id=c.id
        AND m.status IN ('received','sent','delivered','read') AND nullif(btrim(m.body),'') IS NOT NULL)
      ON CONFLICT(owner_uid,conversation_id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER omni_memory_policy_changed AFTER INSERT OR UPDATE OF enabled ON public.ai_customer_memory_policy
  FOR EACH ROW EXECUTE FUNCTION public.omni_memory_policy_changed();

-- Move the previous opt-in preferences into the unified facts store. Retain
-- the old table for rollback inspection, and stop its independent capture.
INSERT INTO public.ai_customer_facts(owner_uid,customer_id,key,value,verification,source_message_id,
  source_conversation_id,origin,protected,blocked,observed_at)
SELECT p.owner_uid,p.customer_id,CASE p.key WHEN 'color' THEN 'product_preference' ELSE 'delivery' END,
  CASE WHEN p.blocked THEN '[bloqueado]' ELSE p.value END,'confirmed',p.source_message_id,m.conversation_id,
  CASE WHEN p.source_message_id IS NULL THEN 'operator' ELSE 'ai' END,
  p.source_message_id IS NULL,p.blocked,p.observed_at
FROM public.ai_customer_preferences p JOIN public.customers u ON u.id=p.customer_id AND u.user_id=p.owner_uid
LEFT JOIN public.omni_messages m ON m.id=p.source_message_id AND m.owner_uid=p.owner_uid
WHERE p.blocked OR p.expires_at IS NULL OR p.expires_at>now()
ON CONFLICT DO NOTHING;
-- Existing businesses that already enabled customer memory also receive a
-- durable initial job for each conversation with messages.
INSERT INTO public.omni_memory_jobs(owner_uid,conversation_id)
  SELECT c.owner_uid,c.id FROM public.omni_conversations c
  JOIN public.ai_customer_memory_policy p ON p.owner_uid=c.owner_uid AND p.enabled
  WHERE EXISTS(SELECT 1 FROM public.omni_messages m WHERE m.owner_uid=c.owner_uid AND m.conversation_id=c.id
    AND m.status IN ('received','sent','delivered','read') AND nullif(btrim(m.body),'') IS NOT NULL)
  ON CONFLICT(owner_uid,conversation_id) DO NOTHING;
DROP TRIGGER ai_customer_preference_capture ON public.omni_messages;
ALTER FUNCTION public.ai_customer_preferences_manage(text,uuid,text,text) RENAME TO ai_customer_preferences_legacy_manage;
REVOKE ALL ON FUNCTION public.ai_customer_preferences_legacy_manage(text,uuid,text,text) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.ai_customer_preferences_manage(p_action text,p_customer uuid DEFAULT NULL,p_key text DEFAULT NULL,p_value text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb;
BEGIN
  IF p_action NOT IN ('list','enable','disable') OR p_action IS NULL THEN RAISE EXCEPTION 'Usá el panel de memoria del cliente'; END IF;
  r:=ai_customer_preferences_legacy_manage(p_action,NULL,NULL,NULL);
  RETURN r||'{"preferences":[]}'::jsonb;
END $$;
CREATE OR REPLACE FUNCTION public.ai_customer_preferences_read(p_owner uuid,p_conversation uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT '[]'::jsonb $$;
REVOKE ALL ON FUNCTION public.ai_customer_preferences_manage(text,uuid,text,text),
  public.ai_customer_preferences_read(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_customer_preferences_manage(text,uuid,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ai_customer_preferences_read(uuid,uuid) TO service_role;

REVOKE ALL ON FUNCTION public.omni_memory_safe(text),public.omni_memory_enqueue(),public.omni_memory_link_changed(),
  public.omni_memory_worker(text,uuid,uuid,uuid,uuid,jsonb),public.omni_memory_answer_context(uuid,uuid,uuid),
  public.omni_memory_panel(text,uuid,jsonb),public.omni_memory_policy_changed(),public.omni_memory_source_delete() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.omni_memory_worker(text,uuid,uuid,uuid,uuid,jsonb),
  public.omni_memory_answer_context(uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.omni_memory_panel(text,uuid,jsonb) TO authenticated;

-- Permit only confirmed, linked customer facts to carry commercial context
-- across conversations. A saved locality never verifies a shipping price.
ALTER FUNCTION public.ai_omni_semantic_context(uuid,uuid,uuid,jsonb,jsonb)
  RENAME TO ai_omni_semantic_context_before_customer;
REVOKE ALL ON FUNCTION public.ai_omni_semantic_context_before_customer(uuid,uuid,uuid,jsonb,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_omni_semantic_context(p_owner uuid,p_worker uuid,p_id uuid,p_payload jsonb,p_plan jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions,pg_temp AS $$
DECLARE r jsonb; ctx jsonb; plan jsonb; st jsonb; rules jsonb; typ text; city text; conv uuid; changed boolean:=false;
BEGIN
  r:=ai_omni_semantic_context_before_customer(p_owner,p_worker,p_id,p_payload,p_plan);
  IF r IS NULL THEN RETURN NULL; END IF;
  ctx:=omni_memory_answer_context(p_owner,p_worker,p_id);
  IF ctx IS NULL THEN RETURN NULL; END IF;
  SELECT x->>'value' INTO typ FROM jsonb_array_elements(coalesce(ctx->'facts','[]')) x WHERE x->>'key'='customer_type';
  SELECT x->>'value' INTO city FROM jsonb_array_elements(coalesce(ctx->'facts','[]')) x WHERE x->>'key'='locality';
  plan:=r->'semantic_plan';st:=coalesce(r->'task_state','{}'::jsonb);rules:=r->'rules';
  IF coalesce(p_plan->>'audienceQuote','')='' AND p_plan->>'audience'='wholesale' AND typ IN ('revendedor','minorista') THEN
    plan:=jsonb_set(plan,'{audience}',to_jsonb(CASE WHEN typ='revendedor' THEN 'wholesale'::text ELSE 'retail'::text END));
    st:=jsonb_set(st,'{tipo_venta}',plan->'audience');
    IF typ='revendedor' THEN
      st:=st-'tarifa_envio'-'localidad_envio_confirmada';
      rules:=ai_teaching_rules(p_owner,'atencion');
    END IF;
    changed:=true;
  END IF;
  IF city IS NOT NULL AND length(city)<=80 AND coalesce(p_plan->>'localityQuote','')=''
    AND lower(btrim(p_plan->>'locality'))=lower(btrim(city)) THEN
    plan:=jsonb_set(plan,'{locality}',to_jsonb(city));
    st:=jsonb_set(st,'{localidad_conocida}',to_jsonb(city));changed:=true;
  END IF;
  IF changed THEN
    UPDATE omni_suggestions SET sources=coalesce(sources,'{}')||
      jsonb_build_object('semantic_plan',plan,'semantic_rules',rules)
      WHERE owner_uid=p_owner AND id=p_id AND worker_id=p_worker AND status='processing';
    r:=r||jsonb_build_object('semantic_plan',plan,'task_state',st,'rules',rules);
  END IF;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.ai_omni_semantic_context(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_omni_semantic_context(uuid,uuid,uuid,jsonb,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;

