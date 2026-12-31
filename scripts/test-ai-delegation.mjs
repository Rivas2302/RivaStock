import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('delegation requires explicit same-owner scope and rechecks target and caller',async()=>{
 const db=new PGlite();
 const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 caller='20000000-0000-4000-8000-000000000001',target='20000000-0000-4000-8000-000000000002',
 foreign='20000000-0000-4000-8000-000000000003';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const manage=(ids)=>q('SELECT ai_agent_delegation_manage($1,1,$2) x',[caller,ids]);
 const lookup=(id,stamp=null)=>q('SELECT ai_agent_delegate_context($1,$2,$3,$4,$5) x',[owner,caller,caller,id,stamp]);
 try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
 CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
 CREATE FUNCTION business_module_enabled(uuid,text) RETURNS bool LANGUAGE sql AS $$ SELECT true $$;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE TABLE ai_agent_profiles(id uuid PRIMARY KEY,owner_uid uuid,name text,goal text,destination text,model text,effort text,
   status text,revision int,tools text[],updated_at timestamptz,UNIQUE(owner_uid,id));
 CREATE TABLE ai_agent_capabilities(name text PRIMARY KEY,description text,module text,risk text);
 CREATE TABLE ai_agent_job_snapshots(owner_uid uuid,profile_id uuid);
 CREATE FUNCTION ai_teaching_rules(uuid,text) RETURNS jsonb LANGUAGE sql AS $$
   SELECT CASE WHEN $2='ventas' THEN '["común","privado"]'::jsonb ELSE '["común"]'::jsonb END $$;
 CREATE FUNCTION ai_agent_job_guard(text,uuid,uuid,uuid,text) RETURNS jsonb LANGUAGE sql AS $$
   SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_agent_profiles WHERE id=$4 AND owner_uid=$2 AND status='active' AND 'agente_consultar'=ANY(tools))
     THEN jsonb_build_object('restricted',true,'id',id,'revision',revision,'rules',ai_teaching_rules($2,destination))
     ELSE '{"restricted":false}'::jsonb END FROM ai_agent_profiles WHERE id=$4 $$;
 `);
 await db.query('INSERT INTO auth.users VALUES ($1),($2)',[owner,other]);
 await db.query(`INSERT INTO ai_agent_profiles VALUES
 ($1,$4,'Ventas','Ayudar','ventas','gpt-6-luna','high','active',1,'{}',now()),
 ($2,$4,'Stock','Revisar','stock','gpt-6-luna','high','active',1,'{}',now()),
 ($3,$5,'Otro','Privado','stock','gpt-6-luna','high','active',1,'{}',now())`,[caller,target,foreign,owner,other]);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228220000_ai_agent_delegation.sql',import.meta.url),'utf8'));
 await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
 await assert.rejects(manage([caller]),/inválidos/);
 await assert.rejects(manage([foreign]),/activos/);
 await manage([target]);
 await assert.rejects(lookup(target),/inválido/);
 await db.query("UPDATE ai_agent_profiles SET status='active' WHERE id=$1",[caller]);
 const context=await lookup(target);
 assert.deepEqual(context.rules,['común']);
 assert.equal(context.name,'Stock');
 assert.equal((await lookup(target,context.stamp)).stamp,context.stamp);
 await assert.rejects(lookup(foreign),/autorizado/);
 await db.query('UPDATE ai_agent_profiles SET revision=revision+1 WHERE id=$1',[target]);
 await assert.rejects(lookup(target,context.stamp),/cambió/);
 await db.query("UPDATE ai_agent_profiles SET status='paused' WHERE id=$1",[target]);
 await assert.rejects(lookup(target),/autorizado/);
 }finally{await db.close();}
});
