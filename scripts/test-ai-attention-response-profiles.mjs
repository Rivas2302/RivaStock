import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
let db;
const owner='10000000-0000-4000-8000-000000000001', other='10000000-0000-4000-8000-000000000002';
const worker='20000000-0000-4000-8000-000000000001', conversation='30000000-0000-4000-8000-000000000001';
const suggestion='40000000-0000-4000-8000-000000000001', product='50000000-0000-4000-8000-000000000001';
const plan={intent:'delivery',audience:'retail',audienceQuote:'',productQuery:'auricular S20',productQuote:'auricular S20',
  reference:'keep',selected:true,locality:'General Pico',localityQuote:'Soy de General Pico',retrievalQuery:'entrega minorista'};
const payload={question:'entrega minorista',original_question:'¿Qué vale el envío?',model:'Xenova/multilingual-e5-small',
  embedding:null,catalog_protocol:1,unified_protocol:2};
before(async()=>{
  db=new PGlite();
  // Minimal schema and explicit stubs for the existing retrieval functions.
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $stub$ SELECT nullif(current_setting('test.uid',true),'')::uuid $stub$;
    CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS $stub$ SELECT auth.uid() $stub$;
    CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $stub$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $stub$;
    CREATE SCHEMA extensions; CREATE DOMAIN extensions.vector AS text;
    CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
    CREATE TABLE omni_conversations(id uuid PRIMARY KEY,owner_uid uuid,control text,version bigint);
    CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,version bigint,status text,
      worker_id uuid,lease_until timestamptz,sources jsonb,answer text,created_at timestamptz default now(),available_at timestamptz default now());
    CREATE TABLE omni_messages(id uuid default gen_random_uuid(),owner_uid uuid,conversation_id uuid,direction text,status text,body text,occurred_at timestamptz default now());
    CREATE TABLE omni_outbox(id uuid default gen_random_uuid(),owner_uid uuid,conversation_id uuid,request_key uuid,body text,auto_suggestion_id uuid,auto_image_order integer,auto_product_id uuid,auto_product_price numeric,error_code text,status text default 'pending',available_at timestamptz default now(),created_at timestamptz default now(),unique(owner_uid,request_key));
    CREATE TABLE omni_settings(owner_uid uuid,suggestions_enabled boolean,auto_reply_enabled boolean,agent_text_model text,agent_fallback text,agent_greeting text,agent_multimedia_enabled boolean,auto_reply_since timestamptz default now()-interval '1 day',agent_full_stock boolean default true,agent_share_images boolean default true);
    CREATE TABLE ai_unified_attention(owner_uid uuid,enabled boolean);
    CREATE TABLE products(id uuid,user_id uuid,name text,stock numeric,sale_price numeric);
    CREATE TABLE ai_teaching_assignments(owner_uid uuid,teaching_id uuid,version_id uuid,destination text, UNIQUE(owner_uid,teaching_id,destination));
    CREATE TABLE ai_teaching_versions(owner_uid uuid,teaching_id uuid,id uuid,content text,created_at timestamptz DEFAULT now(), UNIQUE(owner_uid,id));
    CREATE TABLE ai_teaching_expirations(owner_uid uuid,version_id uuid,expires_at timestamptz,approved_by uuid, PRIMARY KEY(owner_uid,version_id));
    CREATE TABLE ai_document_source_grants(owner_uid uuid,document_id uuid,version_id uuid,destination text);
    CREATE TABLE knowledge_documents(user_id uuid,id uuid,status text,rag_enabled boolean,index_status text,published_version_id uuid,indexed_version_id uuid);
    CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT btrim(regexp_replace(translate(lower(coalesce($1,'')),'áéíóúüñ','aeiouun'),'[^a-z0-9]+',' ','g')) $$;
    CREATE FUNCTION ai_omni_pending_question(uuid,uuid) RETURNS text LANGUAGE sql STABLE AS $$
      SELECT string_agg(body,E'\n' ORDER BY occurred_at,id) FROM omni_messages WHERE owner_uid=$1 AND conversation_id=$2 AND direction='incoming' AND occurred_at>coalesce((SELECT max(occurred_at) FROM omni_messages WHERE owner_uid=$1 AND conversation_id=$2 AND direction='outgoing'),'-infinity'::timestamptz) $$;
    CREATE FUNCTION omni_agent_media_list(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
    CREATE FUNCTION ai_teaching_rules(uuid,text) RETURNS jsonb LANGUAGE sql AS $$
      SELECT coalesce(jsonb_agg(v.content),'[]') FROM ai_teaching_assignments a JOIN ai_teaching_versions v
        ON v.owner_uid=a.owner_uid AND v.teaching_id=a.teaching_id AND v.id=a.version_id
      WHERE a.owner_uid=$1 AND a.destination=$2 $$;
    CREATE FUNCTION knowledge_match_chunks(uuid,extensions.vector,text,integer,jsonb,text)
      RETURNS TABLE(document_id uuid,version_id uuid,title text,section_path text,content text,score float8,text_rank float8,similarity float8)
      LANGUAGE sql AS $$ SELECT null::uuid,null::uuid,null::text,null::text,null::text,0::float8,0::float8,0::float8 WHERE false $$;
    CREATE FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
    DECLARE p jsonb;
    BEGIN
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'price',sale_price,'availability','in_stock')),'[]')
        INTO p FROM products WHERE user_id=$1 AND stock>0 AND (strpos(lower($4->>'original_question'),lower(name))>0 OR strpos(lower($4->>'original_question'),'auriculares')>0);
      UPDATE omni_suggestions SET sources=jsonb_build_object('products',p,'documents','[]'::jsonb) WHERE id=$3;
      RETURN jsonb_build_object('products',p,'sources','[]'::jsonb,'rules',ai_teaching_rules($1,'atencion'),'skills','[]'::jsonb,'task_state','{}'::jsonb);
    END $$;
  `);
  const migration=await readFile(new URL('../supabase/migrations/20270101211314_omni_semantic_conversation.sql',import.meta.url),'utf8');
  await db.exec(migration);
  await db.exec(await readFile(new URL('../supabase/migrations/20270101214934_omni_grounded_multiturn_replies.sql',import.meta.url),'utf8'));
  await db.exec(`
    CREATE FUNCTION omni_agent_photo(uuid,uuid,numeric) RETURNS text LANGUAGE sql STABLE AS $stub$
      SELECT 'https://example.test/photo' WHERE EXISTS(SELECT 1 FROM products WHERE user_id=$1 AND id=$2 AND sale_price=$3 AND stock>0) $stub$;
    CREATE FUNCTION omni_photo_followup_target(uuid,uuid,jsonb) RETURNS uuid LANGUAGE sql AS $stub$ SELECT NULL::uuid $stub$;
    CREATE FUNCTION omni_conversational_photo_acceptance(uuid,uuid) RETURNS boolean LANGUAGE sql AS $stub$ SELECT false $stub$;
    CREATE FUNCTION omni_agent_should_share_images(text) RETURNS boolean LANGUAGE sql AS $stub$ SELECT true $stub$;
    CREATE FUNCTION omni_agent_price(numeric) RETURNS text LANGUAGE sql AS $stub$ SELECT $1::text $stub$;
  `);
  await db.exec(await readFile(new URL('../supabase/migrations/20270101220627_omni_photo_offer.sql',import.meta.url),'utf8'));
  await db.exec(`CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL::uuid,p_payload jsonb DEFAULT '{}'::jsonb) RETURNS jsonb LANGUAGE plpgsql AS $stub$ BEGIN UPDATE omni_suggestions SET status=CASE WHEN p_action='complete' THEN 'ready' ELSE 'failed' END,answer=p_payload->>'answer',worker_id=NULL,lease_until=NULL WHERE id=p_id; RETURN '{"ok":true}'::jsonb; END $stub$`);

  await db.exec(`
    CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid,instruction text,
      proposal text,reply text,status text,replaces_id uuid,restored_from_id uuid,image_job_id uuid,worker_id uuid,lease_until timestamptz,
      created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE ai_teaching_simulations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid,status text DEFAULT 'queued',
      worker_id uuid,lease_until timestamptz,error_code text,updated_at timestamptz DEFAULT now());
    CREATE FUNCTION ai_teaching_expire(uuid) RETURNS integer LANGUAGE sql AS $stub$ SELECT 0 $stub$;
    CREATE FUNCTION ai_teaching_simulation_manage(p_action text,p_id uuid DEFAULT NULL,p_candidate uuid DEFAULT NULL,p_questions jsonb DEFAULT NULL)
      RETURNS jsonb LANGUAGE plpgsql AS $stub$ DECLARE sid uuid; BEGIN
        IF p_action='create' THEN INSERT INTO ai_teaching_simulations(owner_uid) VALUES(auth.uid()) RETURNING id INTO sid;
        ELSE sid:=p_id; END IF; RETURN jsonb_build_object('id',sid,'status','queued'); END $stub$;
    CREATE FUNCTION ai_teaching_simulation_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL,p_result jsonb DEFAULT NULL)
      RETURNS jsonb LANGUAGE plpgsql AS $stub$ BEGIN
        IF p_action='claim' THEN UPDATE ai_teaching_simulations SET status='processing',worker_id=p_worker
          WHERE owner_uid=p_owner AND id=p_id AND status='queued'; IF NOT FOUND THEN RETURN NULL; END IF;
          RETURN jsonb_build_object('id',p_id); END IF; RETURN '{"ok":true}'::jsonb; END $stub$;
  `);
  const versionMigration=await readFile(new URL('../supabase/migrations/20261228210000_ai_document_source_grants.sql',import.meta.url),'utf8');
  function section(start,end) { const a=versionMigration.indexOf(start),b=versionMigration.indexOf(end,a);
    assert.ok(a>=0&&b>a); return versionMigration.slice(a,b); }
  await db.exec(section('CREATE FUNCTION public.ai_teaching_sync_turn()', '-- Resolve only'));
  await db.exec(section('CREATE OR REPLACE FUNCTION public.omni_training_manage(', '-- A change in the active policy'));
  await db.exec(await readFile(new URL('../supabase/migrations/20270101222000_ai_attention_response_profiles.sql',import.meta.url),'utf8'));
}, {timeout:60000});
const query=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.x;
beforeEach(async()=>{
  await db.exec('TRUNCATE ai_bridge_devices,omni_conversations,omni_messages,products,ai_attention_response_profiles,ai_teaching_simulations,omni_agent_training_turns,ai_teaching_expirations,ai_teaching_assignments,ai_teaching_versions,omni_suggestions,omni_outbox,auth.users CASCADE');
  await db.query('INSERT INTO auth.users VALUES($1),($2)',[owner,other]);
  await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
});
test('preferences are isolated and reject stale writes',async()=>{
  assert.equal((await query("SELECT ai_attention_response_profile_manage('get') x")).mode,'personalized');
  const saved=await query("SELECT ai_attention_response_profile_manage('save','list','Mostrá dos opciones',0) x");
  assert.equal(saved.mode,'list'); assert.equal(Number(saved.revision),1);
  await assert.rejects(()=>query("SELECT ai_attention_response_profile_manage('save','offer','',0) x"),/cambió/);
  await db.query("SELECT set_config('test.uid',$1,false)",[other]);
  assert.equal((await query("SELECT ai_attention_response_profile_manage('get') x")).mode,'personalized');
  await db.query("SELECT set_config('test.uid','',false)");
  await assert.rejects(()=>query("SELECT ai_attention_response_profile_manage('get') x"),/permiso/);
});
test('editing an approved teaching preserves its destinations and expiration',async()=>{
  const id=await query("INSERT INTO omni_agent_training_turns(owner_uid,instruction,proposal,reply,status,image_job_id) VALUES($1,'Enseñar','Saludá de vos','Aprobado','proposed',$2) RETURNING id x",[owner,product]);
  await query("SELECT omni_training_manage('approve',NULL,$1) x",[id]);
  await db.query("INSERT INTO ai_teaching_assignments VALUES($1,$2,$2,'ventas')",[owner,id]);
  await db.query("INSERT INTO ai_teaching_expirations VALUES($1,$2,now()+interval '1 day',$1)",[owner,id]);
  await assert.rejects(()=>query('SELECT ai_teaching_edit_active($1,$2,$3) x',[id,'Texto viejo','Saludá por el nombre']),/cambió/);
  const turns=await query('SELECT ai_teaching_edit_active($1,$2,$3) x',[id,'Saludá de vos','Saludá por el nombre']);
  const next=turns.find(t=>t.status==='approved').id;
  assert.equal(await query('SELECT image_job_id x FROM omni_agent_training_turns WHERE id=$1',[next]),product);
  assert.notEqual(next,id);
  const destinations=(await db.query('SELECT destination FROM ai_teaching_assignments WHERE version_id=$1 ORDER BY destination',[next])).rows.map(r=>r.destination);
  assert.deepEqual(destinations,['atencion','ventas']);
  assert.ok(await query('SELECT expires_at x FROM ai_teaching_expirations WHERE owner_uid=$1 AND version_id=$2',[owner,next]));
});
test('simulations snapshot the configuration and invalidate pending work when changed',async()=>{
  const sim=await query("SELECT ai_teaching_simulation_manage('create',NULL,NULL,'[\"Hola\"]') x");
  assert.equal(sim.response_profile.mode,'personalized');
  await query("SELECT ai_attention_response_profile_manage('save','offer','',0) x");
  assert.equal(await query('SELECT status x FROM ai_teaching_simulations WHERE id=$1',[sim.id]),'cancelled');
});
test('personalized mode lets the model compose the reply and list mode does not offer first',async()=>{
  await db.query('INSERT INTO ai_bridge_devices VALUES($1,$2,NULL)',[worker,owner]);
  await db.query("INSERT INTO omni_conversations VALUES($1,$2,'suggest',2)",[conversation,owner]);
  await db.query("INSERT INTO omni_suggestions(id,owner_uid,conversation_id,version,status,worker_id,lease_until,sources) VALUES($1,$2,$3,2,'processing',$4,now()+interval '10 minutes',$5::jsonb)",
    [suggestion,owner,conversation,worker,JSON.stringify({semantic_plan:{intent:'product',audience:'retail',reference:'new',selected:false,productQuery:'auriculares'},products:[{id:product,name:'auricular S20',price:12200,availability:'in_stock'}]})]);
  assert.equal(await query('SELECT ai_omni_grounded_turn_reply($1,$2,$3) x',[owner,worker,suggestion]),null);
  await query("SELECT ai_omni_semantic_finish('complete',$1,$2,$3,$4::jsonb) x",[owner,worker,suggestion,JSON.stringify({answer:'Tenemos auriculares S20.'})]);
  assert.equal(await query("SELECT sources->>'suppress_automatic_photos' x FROM omni_suggestions WHERE id=$1",[suggestion]),'true');
  await query("SELECT ai_attention_response_profile_manage('save','list','',0) x");
  assert.equal(await query("SELECT status x FROM omni_suggestions WHERE id=$1",[suggestion]),'invalid');
});

test('offer and list modes are controlled by the business',async()=>{
  await db.query('INSERT INTO ai_bridge_devices VALUES($1,$2,NULL)',[worker,owner]);
  await db.query("INSERT INTO omni_conversations VALUES($1,$2,'suggest',2)",[conversation,owner]);
  await db.query("INSERT INTO products VALUES($1,$2,'auricular S20',4,12200)",[product,owner]);
  await db.query("INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body) VALUES($1,$2,'incoming','received','Me interesan auriculares')",[owner,conversation]);
  await db.query("INSERT INTO omni_suggestions(id,owner_uid,conversation_id,version,status,worker_id,lease_until,sources) VALUES($1,$2,$3,2,'processing',$4,now()+interval '10 minutes',$5::jsonb)",
    [suggestion,owner,conversation,worker,JSON.stringify({semantic_plan:{intent:'product',audience:'retail',reference:'new',selected:false,productQuery:'auriculares'},products:[{id:product,name:'auricular S20',price:12200,availability:'in_stock'}]})]);
  await query("SELECT ai_attention_response_profile_manage('save','list','',0) x");
  await db.query("UPDATE omni_suggestions SET status='processing',worker_id=$2,lease_until=now()+interval '10 minutes' WHERE id=$1",[suggestion,worker]);
  assert.equal(await query('SELECT ai_omni_grounded_turn_reply($1,$2,$3) x',[owner,worker,suggestion]),null);
  await query("SELECT ai_attention_response_profile_manage('save','offer','',1) x");
  await db.query("UPDATE omni_suggestions SET status='processing',worker_id=$2,lease_until=now()+interval '10 minutes' WHERE id=$1",[suggestion,worker]);
  assert.match(await query('SELECT ai_omni_grounded_turn_reply($1,$2,$3) x',[owner,worker,suggestion]),/fotos y precios/);
});

after(async()=>{await db?.close();});
