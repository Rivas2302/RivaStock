import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('models and destination Skills require current, isolated, reviewed regression evidence',async()=>{
 const db=new PGlite();
 const own='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 worker='20000000-0000-4000-8000-000000000001',prior='30000000-0000-4000-8000-000000000001',
 sim='40000000-0000-4000-8000-000000000001',doc='50000000-0000-4000-8000-000000000001',
 ver='60000000-0000-4000-8000-000000000001';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const change=(action,id=null,kind=null,payload=null,questions=null,expected=null)=>
   q('SELECT ai_change_manage($1,$2,$3,$4,$5,$6) x',[action,id,kind,payload,questions,expected]);
 const workerCall=(action,id=null,result=null)=>q('SELECT ai_teaching_simulation_worker($1,$2,$3,$4,$5) x',[action,own,worker,id,action==='claim'?{change_protocol:1,destination_review_protocol:1}:result]);
 const finish=async(id,answer,protocol=1,destination='atencion')=>{
   await db.query("UPDATE ai_teaching_simulations SET status='processing',worker_id=$1,lease_until=now()+interval '5 minutes' WHERE id=$2",[worker,id]);
   await workerCall('complete',id,{change_protocol:protocol,destination_review_protocol:1,simulation_destination:destination,candidate:[{answer}]});
 };
 try {
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE SCHEMA auth; CREATE SCHEMA extensions;
 CREATE DOMAIN extensions.vector AS text;
 CREATE FUNCTION extensions.vector_distance(extensions.vector,extensions.vector) RETURNS double precision
   LANGUAGE sql IMMUTABLE AS $$ SELECT 1.0::double precision $$;
 CREATE OPERATOR extensions.<=> (LEFTARG=extensions.vector,RIGHTARG=extensions.vector,FUNCTION=extensions.vector_distance);
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY,owner_uid uuid,proposal text,status text,replaces_id uuid,
   source_suggestion_id uuid,restored_from_id uuid,UNIQUE(owner_uid,id));
 CREATE TABLE ai_teaching_versions(owner_uid uuid,teaching_id uuid,id uuid,content text,created_at timestamptz);
 CREATE TABLE ai_teaching_assignments(owner_uid uuid,teaching_id uuid,version_id uuid,destination text);
 CREATE TABLE omni_settings(owner_uid uuid PRIMARY KEY,agent_text_model text);
 CREATE TABLE omni_audit(owner_uid uuid,actor_uid uuid,action text,subject_id text);
 CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
 CREATE TABLE ai_unified_attention(owner_uid uuid,enabled boolean);
 CREATE TABLE ai_skill_bindings(owner_uid uuid,document_id uuid,version_id uuid,destination text,revision uuid,
   description text,conditions text[]);
 CREATE TABLE knowledge_documents(user_id uuid,id uuid,title text,status text,rag_enabled boolean,index_status text,
   published_version_id uuid,indexed_version_id uuid);
 CREATE TABLE knowledge_document_versions(user_id uuid,document_id uuid,id uuid,content_markdown text,extracted_text text);
 CREATE TABLE knowledge_chunks(user_id uuid,document_id uuid,version_id uuid,embedding extensions.vector);
 CREATE TABLE ai_document_source_grants(owner_uid uuid,document_id uuid,version_id uuid,destination text);
 CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT btrim(regexp_replace(lower($1),'[^a-záéíóú0-9]+',' ','g')) $$;
 CREATE FUNCTION ai_teaching_rules(uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_array('Regla '||$2) $$;
 CREATE FUNCTION ai_skill_manage(text,uuid,uuid,text,text,text[],uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
 BEGIN
   DELETE FROM ai_skill_bindings WHERE owner_uid=auth.uid() AND document_id=$2 AND version_id=$3 AND destination=$4;
   IF $1='save' THEN INSERT INTO ai_skill_bindings VALUES(auth.uid(),$2,$3,$4,gen_random_uuid(),$5,$6); END IF;
   RETURN '[]'; END $$;
 CREATE FUNCTION omni_agent_settings(jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
 CREATE FUNCTION omni_training_manage(text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
 INSERT INTO auth.users VALUES ('${own}'),('${other}');
 INSERT INTO ai_bridge_devices VALUES ('${worker}','${own}',NULL);
 INSERT INTO omni_settings VALUES ('${own}','codex-luna');
 INSERT INTO ai_unified_attention VALUES ('${own}',true);
 SET test.uid='${own}';
 `);
 const skillsSql=await readFile(new URL('../supabase/migrations/20261228218000_ai_versioned_skills.sql',import.meta.url),'utf8');
 await db.exec(skillsSql.slice(skillsSql.indexOf('CREATE FUNCTION public.ai_skill_select('),
   skillsSql.indexOf('REVOKE ALL ON FUNCTION ai_skill_select(')));
 for(const file of ['20261228213000_ai_teaching_simulations.sql','20261228223000_ai_teaching_regressions.sql',
   '20261228225000_ai_regression_replay.sql']) {
   if(file.includes('223000')) await db.exec("ALTER TABLE ai_teaching_simulations ADD COLUMN skill_snapshot jsonb NOT NULL DEFAULT '[]'");
   await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
 }
 await db.exec(skillsSql.slice(skillsSql.indexOf('CREATE FUNCTION public.ai_simulation_skill_snapshot()'),
   skillsSql.indexOf('ALTER FUNCTION ai_teaching_simulation_worker(')));
 await db.exec(await readFile(new URL('../supabase/migrations/20261228227000_ai_change_preflight.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261228229000_ai_destination_skill_review.sql',import.meta.url),'utf8'));
 await db.query("INSERT INTO omni_agent_training_turns VALUES ($1,$2,'Garantía','approved',NULL,NULL,NULL)",[prior,own]);
 await db.query(`INSERT INTO ai_teaching_simulations(id,owner_uid,candidate_id,candidate_text,questions,current_rules,
 candidate_rules,source_versions,model,status,result) VALUES ($1,$2,$3,'Garantía','["¿Tiene garantía?"]',
 '[]','[]','[]','codex-luna','completed','{"candidate":[{"answer":"Tiene garantía"}]}')`,[sim,own,prior]);
 await db.query("INSERT INTO ai_teaching_regressions VALUES ($1,$2,$3,'garantía',$1,now())",[own,prior,sim]);
 await assert.rejects(q('SELECT omni_agent_settings($1) x',[{textModel:'codex-astra'}]),/Probá/);
 await assert.rejects(q("SELECT ai_skill_manage('save',$1,$2,'atencion','Regla',ARRAY['garantía'],NULL) x",[doc,ver]),/Probá/);
 let c=await change('create',null,'model',{model:'codex-astra'},['¿Tiene garantía?']);
 assert.equal(await q("SELECT agent_text_model x FROM omni_settings"),'codex-luna');
 await assert.rejects(change('apply',c.id),/pendientes/);
 assert.equal(await q("SELECT ai_teaching_simulation_worker('claim',$1,$2) x",[own,worker]),null);
 let job=await workerCall('claim'); assert.equal(job.candidate_model,'codex-astra'); assert.equal(job.change_protocol,1);
 await finish(job.id,'Tiene garantía',0);
 await assert.rejects(change('review',c.id,null,null,null,'garantía'),/expectativa/);
 await change('cancel',c.id);
 c=await change('create',null,'model',{model:'codex-astra'},['¿Tiene garantía?']);
 job=await workerCall('claim');await finish(job.id,'Tiene garantía');
 await change('review',c.id,null,null,null,'garantía');
 await assert.rejects(change('apply',c.id),/pendientes/);
 job=await workerCall('claim');assert.equal(job.regression_replay,true);
 await finish(job.id,'Sin datos');
 assert.equal((await change('get',c.id)).checks[0].status,'failed');
 await change('retry',c.id);
 job=await workerCall('claim');await finish(job.id,'Tiene garantía');
 await db.exec(`SET test.uid='${other}'`);await assert.rejects(change('get',c.id),/inválido/);
 await db.exec(`SET test.uid='${own}'`);
 assert.equal((await change('apply',c.id)).status,'applied');
 assert.equal(await q("SELECT agent_text_model x FROM omni_settings"),'codex-astra');
 await db.query("INSERT INTO knowledge_documents VALUES ($1,$2,'Garantías','published',true,'ready',$3,$3)",[own,doc,ver]);
 await db.query("INSERT INTO knowledge_document_versions VALUES ($1,$2,$3,'Solicitar comprobante',NULL)",[own,doc,ver]);
 await db.query("INSERT INTO ai_document_source_grants VALUES ($1,$2,$3,'atencion')",[own,doc,ver]);
 c=await change('create',null,'skill',{operation:'save',document_id:doc,version_id:ver,
   description:'Garantías',conditions:['garantía']},['¿Tiene garantía?']);
 job=await workerCall('claim');assert.equal(job.candidate_skills_by_turn[0][0].steps,'Solicitar comprobante');
 assert.equal(await q('SELECT count(*)::int x FROM ai_skill_bindings'),0);
 await finish(job.id,'Solicitar comprobante');
 await change('review',c.id,null,null,null,'comprobante');
 job=await workerCall('claim');await finish(job.id,'Tiene garantía');
 await db.query('UPDATE omni_settings SET agent_text_model=$1',['codex-sol']);
 await assert.rejects(change('apply',c.id),/configuración cambió/);
 assert.equal(await q('SELECT count(*)::int x FROM ai_skill_bindings'),0);
 await change('cancel',c.id);
 c=await change('create',null,'skill',{operation:'save',document_id:doc,version_id:ver,
   description:'Garantías',conditions:['garantía']},['¿Tiene garantía?']);
 job=await workerCall('claim');await finish(job.id,'Solicitar comprobante');
 await change('review',c.id,null,null,null,'comprobante');
 job=await workerCall('claim');await finish(job.id,'Tiene garantía');
 assert.equal((await change('apply',c.id)).status,'applied');
 assert.equal(await q('SELECT count(*)::int x FROM ai_skill_bindings'),1);
 await assert.rejects(q("SELECT ai_skill_manage('remove',$1,$2,'ventas',NULL,NULL,NULL) x",[doc,ver]),/Probá/);
 const salePayload={operation:'save',destination:'ventas',document_id:doc,version_id:ver,
   description:'Venta de garantías',conditions:['garantía']};
 await assert.rejects(change('create',null,'skill',salePayload,['¿Tiene garantía?']),/Versión no autorizada/);
 await db.query("INSERT INTO ai_document_source_grants VALUES ($1,$2,$3,'ventas')",[own,doc,ver]);
 c=await change('create',null,'skill',salePayload,['¿Tiene garantía?']);
 // A pre-upgrade worker must not claim a staged change it cannot evaluate.
 assert.equal(await q("SELECT ai_teaching_simulation_worker('claim',$1,$2,NULL,NULL) x",[own,worker]),null);
 job=await workerCall('claim');await finish(job.id,'Resultado antiguo',1,'atencion');
 assert.equal(await q('SELECT error_code x FROM ai_teaching_simulations WHERE id=$1',[job.id]),'destination_protocol');
 await change('cancel',c.id);
 c=await change('create',null,'skill',salePayload,['¿Tiene garantía?']);
 assert.equal(await q("SELECT ai_teaching_simulation_worker('claim',$1,$2,NULL,$3) x",[own,worker,{change_protocol:1}]),null);
 job=await workerCall('claim');
 assert.equal(job.simulation_destination,'ventas');
 assert.deepEqual(job.current_rules,['Regla ventas']);
 assert.equal(job.candidate_skills_by_turn[0][0].steps,'Solicitar comprobante');
 assert.equal(await q("SELECT count(*)::int x FROM ai_skill_bindings WHERE destination='ventas'"),0);
 await finish(job.id,'Solicitar comprobante',1,'ventas');
 await change('review',c.id,null,null,null,'comprobante');
 assert.equal((await change('apply',c.id)).status,'applied');
 assert.equal(await q("SELECT count(*)::int x FROM ai_skill_bindings WHERE destination='ventas'"),1);
 const secondDoc='55555555-5555-4555-8555-555555555555',secondVer='66666666-6666-4666-8666-666666666666';
 await db.query("INSERT INTO knowledge_documents VALUES ($1,$2,'Reclamos','published',true,'ready',$3,$3)",[own,secondDoc,secondVer]);
 await db.query("INSERT INTO knowledge_document_versions VALUES ($1,$2,$3,'Revisar número',NULL)",[own,secondDoc,secondVer]);
 await db.query("INSERT INTO ai_document_source_grants VALUES ($1,$2,$3,'ventas')",[own,secondDoc,secondVer]);
 c=await change('create',null,'skill',{...salePayload,document_id:secondDoc,version_id:secondVer},['¿Tiene garantía?']);
 job=await workerCall('claim');await finish(job.id,'Revisar número',1,'ventas');
 const reviewed=await change('review',c.id,null,null,null,'número');
 assert.equal(reviewed.checks.length,1);
 job=await workerCall('claim');assert.equal(job.simulation_destination,'ventas');await finish(job.id,'Solicitar comprobante',1,'ventas');
 assert.equal((await change('apply',c.id)).status,'applied');
 const salesSkills=await q("SELECT ai_skill_select($1,'ventas','¿Tiene garantía?') x",[own]);
 assert.equal(salesSkills.length,2);
 assert.ok(salesSkills.some(s=>s.document_id===secondDoc&&s.steps==='Revisar número'));
 const attentionSkills=await q("SELECT ai_skill_select($1,'atencion','¿Tiene garantía?') x",[own]);
 assert.ok(attentionSkills.every(s=>s.document_id!==secondDoc));
 await assert.rejects(change('create',null,'skill',{...salePayload,destination:'marketing'},['¿Tiene garantía?']),/Versión no autorizada/);
 await assert.rejects(change('create',null,'skill',{...salePayload,destination:'stock'},['¿Tiene garantía?']),/Versión no autorizada/);
 await db.query("INSERT INTO ai_document_source_grants VALUES ($1,$2,$3,'marketing')",[own,doc,ver]);
 c=await change('create',null,'skill',{...salePayload,destination:'marketing'},['¿Tiene garantía?']);
 job=await workerCall('claim');
 await db.query("DELETE FROM ai_document_source_grants WHERE destination='marketing'");
 assert.deepEqual(await workerCall('check',job.id),{valid:false});
 await finish(job.id,'Solicitar comprobante',1,'marketing');
 assert.equal(await q("SELECT error_code x FROM ai_teaching_simulations WHERE id=$1",[job.id]),'sources_changed');
 await assert.rejects(change('review',c.id,null,null,null,'comprobante'),/configuración cambió/);
 } finally {await db.close();}
});
