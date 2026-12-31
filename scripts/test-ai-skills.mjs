import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {vector} from '@electric-sql/pglite-pgvector';

test('versioned skills require grants and respect destination, revocation and read permissions',async()=>{
 const db=new PGlite({extensions:{vector}});
 const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 doc='20000000-0000-4000-8000-000000000001',ver='30000000-0000-4000-8000-000000000001';
 const manage=async(action,dest='atencion',revision=null)=>
   (await db.query('SELECT ai_skill_manage($1,$2,$3,$4,$5,$6,$7) AS x',[action,doc,ver,dest,'Procedimiento de garantía',['garantía de auriculares'],revision])).rows[0].x;
 const select=async(uid,dest,q)=>(await db.query('SELECT ai_skill_select($1,$2,$3,NULL) AS x',[uid,dest,q])).rows[0].x;
 try {
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE FUNCTION knowledge_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT CASE WHEN current_setting('test.readonly',true)='yes' THEN NULL ELSE knowledge_owner_for('read') END $$;
 CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql AS $$ SELECT btrim(regexp_replace(translate(lower(coalesce($1,'')),'áéíóú','aeiou'),'[^a-z0-9]+',' ','g')) $$;
 CREATE TABLE knowledge_documents(user_id uuid,id uuid,title text,status text,rag_enabled bool,index_status text,published_version_id uuid,indexed_version_id uuid,PRIMARY KEY(user_id,id));
 CREATE TABLE knowledge_document_versions(user_id uuid,document_id uuid,id uuid,content_markdown text,extracted_text text);
 CREATE TABLE ai_document_source_grants(owner_uid uuid,document_id uuid,version_id uuid,destination text,PRIMARY KEY(owner_uid,document_id,version_id,destination));
 CREATE TABLE knowledge_chunks(user_id uuid,document_id uuid,version_id uuid,embedding extensions.vector(3));
 CREATE TABLE ai_agent_capabilities(name text PRIMARY KEY,description text,module text,risk text);
 CREATE TABLE ai_conversation_compactions(owner_uid uuid);
 CREATE TABLE ai_agent_job_snapshots(owner_uid uuid);
 CREATE TABLE omni_suggestions(owner_uid uuid,id uuid,status text,worker_id uuid,lease_until timestamptz,sources jsonb);
 CREATE TABLE omni_outbox(owner_uid uuid,status text,error_code text,auto_suggestion_id uuid);
 CREATE TABLE ai_unified_attention(owner_uid uuid,enabled bool);
 CREATE TABLE ai_teaching_simulations(id uuid,owner_uid uuid,questions jsonb,worker_id uuid,status text,lease_until timestamptz,updated_at timestamptz);
 CREATE FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
 CREATE FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
 CREATE FUNCTION ai_agent_job_guard(text,uuid,uuid,uuid,text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
   IF $2::text<>current_setting('test.uid') OR $5 IS DISTINCT FROM coalesce(nullif(current_setting('test.tool',true),''),$5)
    THEN RAISE EXCEPTION 'Sin permiso'; END IF;
   RETURN jsonb_build_object('restricted',true,'destination','ventas'); END $$;
 CREATE FUNCTION business_module_enabled(uuid,text) RETURNS bool LANGUAGE sql AS $$ SELECT true $$;
 INSERT INTO knowledge_documents VALUES ('${owner}','${doc}','Garantías','published',true,'ready','${ver}','${ver}');
 INSERT INTO knowledge_document_versions VALUES ('${owner}','${doc}','${ver}','Verificá el comprobante antes de derivar.',NULL);
 INSERT INTO ai_document_source_grants VALUES ('${owner}','${doc}','${ver}','atencion'),('${owner}','${doc}','${ver}','ventas');
 SET test.uid='${owner}';
 `);
 // The earlier restricted knowledge function is a dependency renamed by the migration.
 await db.exec("CREATE FUNCTION ai_agent_knowledge_search(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$");
 await db.exec(await readFile(new URL('../supabase/migrations/20261228218000_ai_versioned_skills.sql',import.meta.url),'utf8'));
 const [skill]=await manage('save');
 assert.equal((await select(owner,'atencion','Necesito garantía de auriculares')).length,1);
 assert.equal((await select(owner,'atencion','Garantía de auriculares123')).length,0);
 assert.equal((await select(owner,'ventas','garantía de auriculares')).length,0);
 assert.equal((await select(other,'atencion','garantía de auriculares')).length,0);
 await assert.rejects(manage('save'),/cambió/);
 await db.exec("SET test.readonly='yes'"); assert.equal((await manage('list')).length,1);
 await assert.rejects(manage('remove','atencion',skill.revision),/Sin permiso/);
 await db.exec("SET test.readonly='no'");
 await manage('save','ventas');
 const found=await select(owner,'ventas','garantía de auriculares');
 const read=async(offset=0)=>(await db.query('SELECT ai_agent_skill_read($1,$2,$3,$4,$5) AS x',
  [owner,other,other,'skill_leer',{document_id:doc,version_id:ver,revision:found[0].revision,offset}])).rows[0].x;
 assert.match((await read()).steps,/comprobante/);
 const search=async()=> (await db.query('SELECT ai_agent_skill_read($1,$2,$3,$4,$5) AS x',
   [owner,other,other,'skills_buscar',{consulta:'garantía de auriculares'}])).rows[0].x;
 const metadata=await search(); assert.equal(metadata.skills.length,1); assert.equal(metadata.skills[0].steps,undefined);
 await db.exec("SET test.tool='skills_buscar'"); await assert.rejects(read(),/Sin permiso/);
 await db.exec("SET test.tool=''");
 await db.exec(`INSERT INTO knowledge_chunks VALUES ('${owner}','${doc}','${ver}','[1,0,0]');`);
 const semantic=(await db.query("SELECT ai_skill_select($1,'ventas','consulta distinta','[1,0,0]'::extensions.vector) AS x",[owner])).rows[0].x;
 assert.equal(semantic.length,1);
 await db.exec(`INSERT INTO ai_teaching_simulations(id,owner_uid,questions,status) VALUES
   ('40000000-0000-4000-8000-000000000001','${owner}','["garantía de auriculares"]','queued')`);
 const snapshot=(await db.query('SELECT skill_snapshot FROM ai_teaching_simulations')).rows[0].skill_snapshot;
 assert.equal(snapshot[0][0].version_id,ver);
 await db.exec(`DELETE FROM ai_document_source_grants WHERE destination='ventas'`);
 assert.equal((await select(owner,'ventas','garantía de auriculares')).length,0);
 assert.equal((await db.query('SELECT status FROM ai_teaching_simulations')).rows[0].status,'cancelled');
 await assert.rejects(read(),/no disponible/);
 await db.exec(`UPDATE knowledge_documents SET published_version_id=NULL`);
 assert.equal((await select(owner,'atencion','garantía de auriculares')).length,0);
 } finally {await db.close();}
});
