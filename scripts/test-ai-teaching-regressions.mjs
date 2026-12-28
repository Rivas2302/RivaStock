import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('corrections require a reviewed, current, tenant-scoped regression',async()=>{
 const db=new PGlite();
 const own='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 worker='20000000-0000-4000-8000-000000000001',candidate='30000000-0000-4000-8000-000000000001',
 version='40000000-0000-4000-8000-000000000001',previous='30000000-0000-4000-8000-000000000002',
 prior='30000000-0000-4000-8000-000000000003',priorSim='50000000-0000-4000-8000-000000000001';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const manage=(a,id)=>q('SELECT omni_training_manage($1,NULL,$2) x',[a,id]);
 const review=(sim,phrase)=>q("SELECT ai_teaching_regression_manage('review',$1,$2,$3) x",[candidate,sim,phrase]);
 try {
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE SCHEMA auth; CREATE SCHEMA extensions;
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY,owner_uid uuid,proposal text,status text,replaces_id uuid,
   source_suggestion_id uuid,restored_from_id uuid,UNIQUE(owner_uid,id));
 CREATE TABLE ai_teaching_versions(owner_uid uuid,teaching_id uuid,id uuid,content text,created_at timestamptz);
 CREATE TABLE ai_teaching_assignments(owner_uid uuid,teaching_id uuid,version_id uuid,destination text);
 CREATE TABLE omni_settings(owner_uid uuid PRIMARY KEY,agent_text_model text);
 CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
 CREATE FUNCTION ai_skill_select(uuid,text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
 CREATE FUNCTION omni_training_manage(text,text,uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
 BEGIN IF $1='approve' THEN UPDATE omni_agent_training_turns SET status='approved' WHERE owner_uid=auth.uid() AND id=$3; END IF;
 RETURN '{"ok":true}'::jsonb; END $$;
 INSERT INTO auth.users VALUES ('${own}'),('${other}');
 INSERT INTO ai_bridge_devices VALUES ('${worker}','${own}',NULL);
 INSERT INTO omni_settings VALUES ('${own}','codex-luna');
 INSERT INTO omni_agent_training_turns VALUES ('${candidate}','${own}','Ofrecer retiro','proposed','${previous}',NULL,NULL);
 INSERT INTO ai_teaching_versions VALUES ('${own}','${version}','${version}','Regla actual',now());
 INSERT INTO ai_teaching_assignments VALUES ('${own}','${version}','${version}','atencion');
 `);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228213000_ai_teaching_simulations.sql',import.meta.url),'utf8'));
 await db.exec("ALTER TABLE ai_teaching_simulations ADD COLUMN skill_snapshot jsonb NOT NULL DEFAULT '[]'");
 await db.exec(await readFile(new URL('../supabase/migrations/20261228223000_ai_teaching_regressions.sql',import.meta.url),'utf8'));
 await db.exec(`CREATE FUNCTION test_skill_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN SELECT jsonb_agg('[]'::jsonb) INTO NEW.skill_snapshot FROM jsonb_array_elements(NEW.questions); RETURN NEW; END $$;
   CREATE TRIGGER test_skill_snapshot BEFORE INSERT ON ai_teaching_simulations FOR EACH ROW EXECUTE FUNCTION test_skill_snapshot();`);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228225000_ai_regression_replay.sql',import.meta.url),'utf8'));
 await db.exec(`SET test.uid='${own}'`);
 await assert.rejects(manage('approve',candidate),/Revisá la prueba/);
 const sim=await q("SELECT ai_teaching_simulation_manage('create',NULL,$1,'[\"¿Puedo retirar?\"]') x",[candidate]);
 await db.query("UPDATE ai_teaching_simulations SET skill_snapshot='[[ ]]'::jsonb WHERE id=$1",[sim.id]);
 await q("SELECT ai_teaching_simulation_worker('claim',$1,$2) x",[own,worker]);
 await q("SELECT ai_teaching_simulation_worker('complete',$1,$2,$3,$4) x",
   [own,worker,sim.id,JSON.stringify({candidate:[{answer:'Podés retirar en el local.'}]})]);
 await assert.rejects(review(sim.id,'Envío gratis'),/expectativa/);
 await db.exec(`SET test.uid='${other}'`);
 await assert.rejects(review(sim.id,'retirar en el local'),/vencida/);
 await db.exec(`SET test.uid='${own}'`);
 await db.query("INSERT INTO omni_agent_training_turns VALUES ($1,$2,'Garantía','approved',NULL,NULL,NULL)",[prior,own]);
 await db.query(`INSERT INTO ai_teaching_simulations(id,owner_uid,candidate_id,candidate_text,questions,current_rules,
   candidate_rules,source_versions,model,status,result) VALUES ($1,$2,$3,'Garantía','["¿Tiene garantía?"]',
   '[]','[]','[]','codex-luna','completed','{"candidate":[{"answer":"Tiene garantía"}]}')`,[priorSim,own,prior]);
 await db.query("INSERT INTO ai_teaching_regressions VALUES ($1,$2,$3,'garantía',$1,now())",[own,prior,priorSim]);
 assert.deepEqual(await review(sim.id,'retirar en el local'),{ok:true});
 let status=await q("SELECT ai_teaching_regression_manage('get',$1) x",[candidate]);
 assert.equal(status.valid,true);assert.equal(status.batch_ready,true);assert.equal(status.checks[0].status,'queued');
 await assert.rejects(manage('approve',candidate),/regresiones pendientes/);
 const replay=await q("SELECT ai_teaching_simulation_worker('claim',$1,$2) x",[own,worker]);
 assert.equal(replay.regression_replay,true);
 assert.deepEqual(replay.questions,['¿Tiene garantía?']);
 await q("SELECT ai_teaching_simulation_worker('complete',$1,$2,$3,$4) x",
   [own,worker,replay.id,JSON.stringify({candidate:[{answer:'No lo sé'}]})]);
 status=await q("SELECT ai_teaching_regression_manage('get',$1) x",[candidate]);
 assert.equal(status.checks[0].status,'failed');
 await assert.rejects(manage('approve',candidate),/regresiones pendientes/);
 await review(sim.id,'retirar en el local');
 const retry=await q("SELECT ai_teaching_simulation_worker('claim',$1,$2) x",[own,worker]);
 assert.equal(await q('SELECT count(*)::int x FROM ai_teaching_simulations WHERE owner_uid=$1 AND regression_replay',[own]),2);
 await q("SELECT ai_teaching_simulation_worker('complete',$1,$2,$3,$4) x",
   [own,worker,retry.id,JSON.stringify({candidate:[{answer:'Tiene garantía'}]})]);
 assert.equal((await q("SELECT ai_teaching_regression_manage('get',$1) x",[candidate])).checks[0].status,'passed');
 await db.exec("UPDATE omni_settings SET agent_text_model='otro'");
 await assert.rejects(manage('approve',candidate),/regresiones pendientes/);
 await db.exec("UPDATE omni_settings SET agent_text_model='codex-luna'; UPDATE omni_agent_training_turns SET proposal='Nueva corrección'");
 await assert.rejects(manage('approve',candidate),/regresiones pendientes/);
 await db.exec("UPDATE omni_agent_training_turns SET proposal='Ofrecer retiro'; UPDATE ai_teaching_versions SET id=gen_random_uuid(); UPDATE ai_teaching_assignments SET version_id=(SELECT id FROM ai_teaching_versions LIMIT 1)");
 await assert.rejects(manage('approve',candidate),/regresiones pendientes/);
 await db.query('UPDATE ai_teaching_versions SET id=$1',[version]);
 await db.query('UPDATE ai_teaching_assignments SET version_id=$1',[version]);
 assert.deepEqual(await manage('approve',candidate),{ok:true});
 } finally {await db.close();}
});
