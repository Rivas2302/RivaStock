import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('independent proposals preserve their conversation and cannot replace a single rule',async()=>{
 const db=new PGlite();
 const owner='10000000-0000-4000-8000-000000000001',worker='20000000-0000-4000-8000-000000000001',
 parent='30000000-0000-4000-8000-000000000001',correction='30000000-0000-4000-8000-000000000002';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const work=(a,id=null,body=null)=>q('SELECT omni_training_worker($1,$2,$3,$4,$5) x',[a,owner,worker,id,body]);
 try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE TABLE ai_bridge_devices(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
 CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid NOT NULL,
   instruction text NOT NULL,reply text,proposal text,status text NOT NULL DEFAULT 'queued',replaces_id uuid,
   source_suggestion_id uuid,worker_id uuid,lease_until timestamptz,created_at timestamptz DEFAULT now(),
   updated_at timestamptz DEFAULT now(),UNIQUE(owner_uid,id));
 CREATE FUNCTION omni_training_manage(text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'proposal',proposal,'status',status)),'[]')
   FROM omni_agent_training_turns WHERE owner_uid=omni_owner_for('admin') $$;
 INSERT INTO auth.users VALUES ('${owner}');
 INSERT INTO ai_bridge_devices VALUES ('${worker}','${owner}',NULL);
 INSERT INTO omni_agent_training_turns(id,owner_uid,instruction) VALUES ('${parent}','${owner}','Enseñá dos reglas');
 `);
 const original=await readFile(new URL('../supabase/migrations/20261228190000_omni_chat_training.sql',import.meta.url),'utf8');
 const start=original.indexOf('CREATE FUNCTION public.omni_training_worker('),end=original.indexOf('REVOKE ALL ON FUNCTION public.omni_training_worker(');
 assert.ok(start>=0 && end>start);await db.exec(original.slice(start,end));
 await db.exec(await readFile(new URL('../supabase/migrations/20261228226000_ai_multiple_teaching_proposals.sql',import.meta.url),'utf8'));
 await db.exec(`SET test.uid='${owner}'`);
 const claim=await work('claim');assert.equal(claim.id,parent);assert.equal(claim.multiple_proposals,true);
 const response=JSON.stringify({reply:'Preparé dos reglas',proposal:'Ofrecer retiro',proposals:['Ofrecer retiro','Informar horario']});
 await work('complete',parent,response);
 assert.equal(await work('complete',parent,response),null);
 const rows=await q("SELECT omni_training_manage('list') x");
 assert.equal(rows.length,2);assert.equal(rows.find(x=>x.id!==parent).parent_turn_id,parent);
 assert.equal(rows.find(x=>x.id===parent).parent_turn_id,null);
 await db.query("INSERT INTO omni_agent_training_turns(id,owner_uid,instruction,replaces_id) VALUES ($1,$2,'Corregir',$3)",[correction,owner,parent]);
 await work('claim');
 await work('complete',correction,response);
 assert.equal(await q('SELECT status x FROM omni_agent_training_turns WHERE id=$1',[correction]),'failed');
 }finally{await db.close();}
});
