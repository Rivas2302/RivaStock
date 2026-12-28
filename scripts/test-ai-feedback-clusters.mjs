import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {vector} from '@electric-sql/pglite-pgvector';

test('similar feedback groups within a tenant and can be silenced independently',async()=>{
 const db=new PGlite({extensions:{vector}});
 const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
 const worker='30000000-0000-4000-8000-000000000001';
 const ids=Array.from({length:5},(_,i)=>'20000000-0000-4000-8000-00000000000'+(i+1));
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const manage=(action,id=null,reason=null)=>q('SELECT ai_feedback_clusters_manage($1,$2,$3) x',[action,id,reason]);
 const record=id=>q("SELECT ai_suggestion_feedback_manage('record',$1,'corregir') x",[id]);
 const context=(uid,id,question,axis)=>q('SELECT omni_suggestion_context_v2($1,$2,$3,$4) x',
   [uid,worker,id,JSON.stringify({unified_protocol:'1',question,model:'Xenova/multilingual-e5-small',
     embedding:Array.from({length:384},(_,i)=>i===axis?1:0)})]);
 try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions;
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower(btrim(coalesce($1,''))) $$;
 CREATE TABLE omni_agent_training_turns(owner_uid uuid,instruction text,status text DEFAULT 'queued');
 CREATE FUNCTION omni_training_manage(text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
 CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,status text,answer text,sources jsonb,worker_id uuid);
 CREATE FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
 INSERT INTO auth.users VALUES ('${owner}'),('${other}');
 `);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228211000_ai_suggestion_feedback.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261228224000_ai_feedback_clusters.sql',import.meta.url),'utf8'));
 for(const [i,id] of ids.entries())await db.query("INSERT INTO omni_suggestions VALUES ($1,$2,'ready','Respuesta','{}',$3)",[id,i===4?other:owner,worker]);
 for(const [i,id] of ids.entries()){
   await db.query("UPDATE omni_suggestions SET status='processing' WHERE id=$1",[id]);
   await context(i===4?other:owner,id,['Garantía de auriculares','Garantía del parlante','Garantía de pantalla','Garantía del parlante','Garantía de auriculares'][i],i===2?1:0);
   await db.query("UPDATE omni_suggestions SET status='ready' WHERE id=$1",[id]);
 }
 await db.exec(`SET test.uid='${owner}'`);
 for(const id of ids.slice(0,4))await record(id);
 let groups=await manage('list');
 assert.deepEqual(groups.map(x=>x.total).sort(),[1,3]);
 const repeated=groups.find(x=>x.total===3), distinct=groups.find(x=>x.total===1);
 await manage('silence',repeated.example_id,'corregir');
 groups=await manage('list');assert.equal(groups.length,1);assert.equal(groups[0].cluster_id,distinct.cluster_id);
 await manage('unsilence',repeated.cluster_id,'corregir');assert.equal((await manage('list')).length,2);
 await manage('snooze',distinct.example_id,'corregir');assert.equal((await manage('list')).length,1);
 await db.exec(`SET test.uid='${other}'`);await record(ids[4]);
 assert.equal((await manage('list'))[0].total,1);
 await assert.rejects(manage('silence',repeated.example_id,'corregir'),/inválido/);
 await db.exec("UPDATE ai_feedback_evidence SET created_at=now()-interval '31 days'");
 assert.equal(await q('SELECT ai_feedback_evidence_cleanup() x'),5);
 }finally{await db.close();}
});
