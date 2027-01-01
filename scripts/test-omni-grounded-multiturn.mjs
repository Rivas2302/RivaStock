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
    CREATE SCHEMA extensions; CREATE DOMAIN extensions.vector AS text;
    CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
    CREATE TABLE omni_conversations(id uuid PRIMARY KEY,owner_uid uuid,control text,version bigint);
    CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,version bigint,status text,
      worker_id uuid,lease_until timestamptz,sources jsonb,answer text,created_at timestamptz default now(),available_at timestamptz default now());
    CREATE TABLE omni_messages(id uuid default gen_random_uuid(),owner_uid uuid,conversation_id uuid,direction text,status text,body text,occurred_at timestamptz default now());
    CREATE TABLE omni_settings(owner_uid uuid,suggestions_enabled boolean,auto_reply_enabled boolean,agent_text_model text,agent_fallback text,agent_greeting text,agent_multimedia_enabled boolean);
    CREATE TABLE ai_unified_attention(owner_uid uuid,enabled boolean);
    CREATE TABLE products(id uuid,user_id uuid,name text,stock numeric,sale_price numeric);
    CREATE TABLE ai_teaching_assignments(owner_uid uuid,teaching_id uuid,version_id uuid,destination text);
    CREATE TABLE ai_teaching_versions(owner_uid uuid,teaching_id uuid,id uuid,content text);
    CREATE TABLE ai_teaching_expirations(owner_uid uuid,version_id uuid,expires_at timestamptz);
    CREATE TABLE ai_document_source_grants(owner_uid uuid,document_id uuid,version_id uuid,destination text);
    CREATE TABLE knowledge_documents(user_id uuid,id uuid,status text,rag_enabled boolean,index_status text,published_version_id uuid,indexed_version_id uuid);
    CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT btrim(regexp_replace(translate(lower(coalesce($1,'')),'áéíóúüñ','aeiouun'),'[^a-z0-9]+',' ','g')) $$;
    CREATE FUNCTION ai_omni_pending_question(uuid,uuid) RETURNS text LANGUAGE sql STABLE AS $$
      SELECT string_agg(body,E'\n' ORDER BY occurred_at,id) FROM omni_messages WHERE owner_uid=$1 AND conversation_id=$2 AND direction='incoming' $$;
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
  await db.exec(`CREATE OR REPLACE FUNCTION public.omni_suggestion_worker(p_action text,p_owner uuid,p_worker uuid,p_id uuid DEFAULT NULL::uuid,p_payload jsonb DEFAULT '{}'::jsonb) RETURNS jsonb LANGUAGE plpgsql AS $stub$ BEGIN UPDATE omni_suggestions SET status=CASE WHEN p_action='complete' THEN 'ready' ELSE 'failed' END,answer=p_payload->>'answer',worker_id=NULL,lease_until=NULL WHERE id=p_id; RETURN '{"ok":true}'::jsonb; END $stub$`);
}, {timeout:60000});
after(async()=>{await db?.close();});
beforeEach(async()=>{
  await db.exec(`TRUNCATE omni_semantic_memory,omni_suggestions,omni_messages,omni_conversations,ai_bridge_devices,
    omni_settings,ai_unified_attention,products,ai_teaching_assignments,ai_teaching_versions,ai_teaching_expirations;`);
  await db.query('INSERT INTO ai_bridge_devices VALUES($1,$2,NULL)',[worker,owner]);
  await db.query("INSERT INTO omni_conversations VALUES($1,$2,'suggest',2)",[conversation,owner]);
  await db.query("INSERT INTO omni_suggestions(id,owner_uid,conversation_id,version,status,worker_id,lease_until) VALUES($1,$2,$3,2,'processing',$4,now()+interval '10 minutes')",[suggestion,owner,conversation,worker]);
  await db.query("INSERT INTO omni_settings VALUES($1,true,true,'codex-luna','Genérico','Hola',false)",[owner]);
  await db.query('INSERT INTO ai_unified_attention VALUES($1,true)',[owner]);
  await db.query("INSERT INTO products VALUES($1,$2,'auricular S20',4,12200)",[product,owner]);
  await db.query("INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body,occurred_at) VALUES($1,$2,'incoming','received','Soy de General Pico',now()-interval '2 minutes'),($1,$2,'incoming','received','¿Qué vale el envío?',now())",[owner,conversation]);
  await db.exec(`INSERT INTO ai_teaching_assignments VALUES
    ('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001','atencion');
    INSERT INTO ai_teaching_versions VALUES
    ('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001',
    'Tarifa vigente autorizada por Administración para ventas minoristas: el envío a domicilio dentro de General Pico cuesta $3.000.');`);
});
async function context(p=plan,who=owner) {
  const q=(await db.query('SELECT ai_omni_pending_question($1,$2) q',[owner,conversation])).rows[0].q;
  return (await db.query('SELECT ai_omni_semantic_context($1,$2,$3,$4::jsonb,$5::jsonb) AS result',
    [who,worker,suggestion,JSON.stringify({...payload,original_question:q}),JSON.stringify(p)])).rows[0].result;
}

test('mixed pending messages retain both shipping and product questions after model failure',async()=>{
  await db.exec('TRUNCATE omni_messages');
  await db.query("INSERT INTO omni_messages(owner_uid,conversation_id,direction,status,body,occurred_at) VALUES($1,$2,'incoming','received','Soy de general pico, podrias decirme cuanto cuesta el envio?',now()-interval '2 seconds'),($1,$2,'incoming','received','Y otra cosa tambien me interesa comprar auriculares, no se que modelos tenes disponibles.',now())",[owner,conversation]);
  const q=(await db.query('SELECT ai_omni_pending_question($1,$2) q',[owner,conversation])).rows[0].q;
  const result=await context({...plan,intent:'product',reference:'new',selected:false,productQuery:'auriculares',productQuote:'comprar auriculares',locality:'General Pico'});
  assert.equal(result.task_state.tarifa_envio,'TARIFA_ENVIO_LOCAL_VERIFICADA');
  assert.equal(result.products.length,1);
  const done=(await db.query('SELECT ai_omni_semantic_finish($1,$2,$3,$4,$5::jsonb) r',['fail',owner,worker,suggestion,'{}'])).rows[0].r;
  assert.equal(done.ok,true);
  const row=(await db.query('SELECT status,answer FROM omni_suggestions WHERE id=$1',[suggestion])).rows[0];
  assert.equal(row.status,'ready'); assert.ok(row.answer.includes('General Pico cuesta $3.000'));
  assert.ok(row.answer.includes('auricular S20 · $12.200'));
  assert.match(q,/cuanto cuesta el envio/);
});
test('never invents a local rate for an unconfirmed city or wholesale',async()=>{
  const result=await context({...plan,intent:'product',reference:'new',selected:false,productQuery:'auriculares',productQuote:'auricular S20',locality:'Federal'});
  assert.equal(result.task_state.tarifa_envio,undefined);
  assert.equal((await db.query('SELECT ai_omni_grounded_turn_reply($1,$2,$3) r',[owner,worker,suggestion])).rows[0].r,null);
});
test('rejects invented product references from merchant messages',async()=>{
  const result=await context({...plan,intent:'delivery',reference:'keep',productQuery:'Marcadores Sharpie',productQuote:'Marcadores Sharpie'});
  assert.equal(result.semantic_plan.productQuery,''); assert.equal(result.semantic_plan.reference,'none');
  assert.equal(result.products.length,0);
});
test('rejects wholesale and other workers even when a local quote exists',async()=>{
  await context({...plan,audience:'wholesale',audienceQuote:'por mayor'});
  assert.equal((await db.query('SELECT ai_omni_grounded_turn_reply($1,$2,$3) r',[other,worker,suggestion])).rows[0].r,null);
});

