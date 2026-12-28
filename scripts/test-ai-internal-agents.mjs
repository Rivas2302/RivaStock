import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('internal agents enforce tenant, revision, tool scope and pause',async()=>{
  const {vector}=await import('@electric-sql/pglite-pgvector');
  const db=new PGlite({extensions:{vector}});
  const own='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
  const chat='20000000-0000-4000-8000-000000000001',job='30000000-0000-4000-8000-000000000001';
  const worker='40000000-0000-4000-8000-000000000001';
  const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION public.prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions;
      CREATE TABLE knowledge_documents(user_id uuid,id uuid,status text,rag_enabled boolean,index_status text,
        published_version_id uuid,indexed_version_id uuid);
      CREATE TABLE ai_document_source_grants(owner_uid uuid,document_id uuid,version_id uuid,destination text);
      CREATE FUNCTION knowledge_match_chunks(uuid,extensions.vector,text,integer,jsonb,text)
        RETURNS TABLE(document_id uuid,version_id uuid,title text,section_path text,content text,
          score double precision,text_rank double precision,similarity double precision)
        LANGUAGE sql STABLE AS $$ SELECT d.id,d.published_version_id,'Guía','Sección','Contenido',1::float8,1::float8,0::float8
          FROM knowledge_documents d WHERE d.user_id=$1 AND ($5->'document_ids') ? d.id::text $$;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION omni_owner_for(action text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
      CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN; END $$;
      CREATE FUNCTION business_module_enabled(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT coalesce(nullif(current_setting('test.module',true),''),'true')::boolean $$;
      CREATE TABLE ai_chats(id uuid PRIMARY KEY,user_id uuid,provider text,provider_session_id text,UNIQUE(user_id,id));
      CREATE TABLE ai_jobs(id uuid PRIMARY KEY,user_id uuid,chat_id uuid,worker_id uuid,status text,provider text);
      CREATE FUNCTION ai_teaching_rules(uuid,text) RETURNS jsonb LANGUAGE sql STABLE AS
        $$ SELECT coalesce(nullif(current_setting('test.rules',true),''),'[]')::jsonb $$;
      INSERT INTO auth.users VALUES ('${own}'),('${other}');
      INSERT INTO ai_chats VALUES ('${chat}','${own}','codex','session');
      INSERT INTO ai_jobs VALUES ('${job}','${own}','${chat}','${worker}','completed','codex');
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228214000_ai_internal_agents.sql',import.meta.url),'utf8'));
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    const manage=async(action,id=null,rev=null,data=null)=>(await q('SELECT ai_agent_profile_manage($1,$2,$3::jsonb,$4) AS data',
      [action,id,data?JSON.stringify(data):null,rev]))[0].data;
    const config={name:'Ventas',goal:'Comparar productos',destination:'ventas',tools:['productos_buscar','conocimiento_buscar'],model:'gpt-6-luna',effort:'xhigh'};
    await assert.rejects(manage('create',null,null,{...config,tools:['ejecutar_sql']}),/inválida/);
    const draft=(await manage('create',null,null,config)).profiles[0];
    assert.equal(draft.status,'draft');
    const active=(await manage('activate',draft.id,draft.revision)).profiles[0];
    await assert.rejects(manage('pause',draft.id,draft.revision),/cambió/);
    await q('SELECT ai_chat_agent_manage($1,$2,true)',[chat,active.id]);
    await db.exec(`SET test.uid='${other}';`);
    await assert.rejects(q('SELECT ai_chat_agent_manage($1,$2,true)',[chat,active.id]),/sin permiso/);
    assert.equal((await manage('list')).profiles.length,0);
    await db.exec('RESET ROLE');
    await q("UPDATE ai_jobs SET status='processing' WHERE id=$1",[job]);
    const guard=async(action,tool=null)=>(await q('SELECT ai_agent_job_guard($1,$2,$3,$4,$5) AS data',
      [action,own,worker,job,tool]))[0].data;
    const context=await guard('context');
    assert.equal(context.restricted,true); assert.ok(context.tools.includes('productos_buscar'));
    await guard('tool','productos_buscar');
    const document='50000000-0000-4000-8000-000000000001',version='60000000-0000-4000-8000-000000000001';
    await q("INSERT INTO knowledge_documents VALUES($1,$2,'published',true,'ready',$3,$3)",[own,document,version]);
    await q("INSERT INTO ai_document_source_grants VALUES($1,$2,$3,'marketing')",[own,document,version]);
    const search=async()=> (await q('SELECT ai_agent_knowledge_search($1,$2,$3,$4::jsonb) AS data',
      [own,worker,job,JSON.stringify({consulta:'Guía'})]))[0].data.items;
    assert.deepEqual(await search(),[]);
    await q("INSERT INTO ai_document_source_grants VALUES($1,$2,$3,'ventas')",[own,document,version]);
    assert.equal((await search())[0].version_id,version);
    await q("DELETE FROM ai_document_source_grants WHERE destination='ventas'");
    assert.deepEqual(await search(),[]);
    await db.exec("SET test.module='false'");
    await assert.rejects(guard('tool','productos_buscar'),/módulo IA/);
    await db.exec("RESET test.module");
    await assert.rejects(guard('tool','proponer_desde_preview'),/no autorizada/);
    await db.exec("SET test.rules='[\"Nueva política\"]'");
    await assert.rejects(guard('complete'),/cambió/);
    await db.exec("RESET test.rules");
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    await manage('pause',active.id,active.revision);
    await db.exec('RESET ROLE');
    await assert.rejects(guard('tool','productos_buscar'),/pausado/);
    await assert.rejects(guard('complete'),/pausado/);
  } finally { await db.close(); }
});
