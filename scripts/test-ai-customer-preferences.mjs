import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('cross-visit preferences require explicit CRM identity, expire, and can be forgotten',async()=>{
 const db=new PGlite();
 const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 customer='20000000-0000-4000-8000-000000000001',foreign='20000000-0000-4000-8000-000000000002',
 first='30000000-0000-4000-8000-000000000001',second='30000000-0000-4000-8000-000000000002',
 unlinked='30000000-0000-4000-8000-000000000003',message='40000000-0000-4000-8000-000000000001';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const manage=(action,key=null,value=null,id=customer)=>q('SELECT ai_customer_preferences_manage($1,$2,$3,$4) x',[action,id,key,value]);
 const read=c=>q('SELECT ai_customer_preferences_read($1,$2) x',[owner,c]);
 try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
 CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
 CREATE FUNCTION business_module_enabled(uuid,text) RETURNS bool LANGUAGE sql AS $$ SELECT true $$;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE TABLE customers(id uuid PRIMARY KEY,user_id uuid);
 CREATE TABLE omni_conversations(id uuid PRIMARY KEY,owner_uid uuid,customer_id uuid);
 CREATE TABLE omni_messages(id uuid PRIMARY KEY,owner_uid uuid,conversation_id uuid,direction text,body text,status text,occurred_at timestamptz);
 CREATE TABLE omni_crm_proposals(owner_uid uuid,conversation_id uuid,kind text,status text,result_id uuid,created_at timestamptz DEFAULT now()-interval '1 day');
 CREATE TABLE omni_suggestions(id uuid,owner_uid uuid,conversation_id uuid,status text,worker_id uuid,lease_until timestamptz,sources jsonb);
 CREATE TABLE omni_outbox(id uuid,owner_uid uuid,conversation_id uuid,status text,error_code text,auto_suggestion_id uuid);
 CREATE FUNCTION omni_outbox_claim(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb $$;
 CREATE TABLE ai_unified_attention(owner_uid uuid,enabled bool);
 CREATE FUNCTION omni_suggestion_context_v2(uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb $$;
 `);
 await db.query('INSERT INTO auth.users VALUES ($1),($2)',[owner,other]);
 await db.query('INSERT INTO customers VALUES ($1,$2),($3,$4)',[customer,owner,foreign,other]);
 await db.query('INSERT INTO omni_conversations VALUES ($1,$4,$5),($2,$4,$5),($3,$4,NULL)',[first,second,unlinked,owner,customer]);
 await db.query("INSERT INTO omni_crm_proposals(owner_uid,conversation_id,kind,status,result_id) VALUES ($1,$2,'link','confirmed',$3),($1,$4,'link','confirmed',$3)",[owner,first,customer,second]);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228221000_ai_customer_preferences.sql',import.meta.url),'utf8'));
 await db.query("SELECT set_config('test.uid',$1,false)",[owner]);
 const insert=(id,conv,body)=>db.query("INSERT INTO omni_messages VALUES ($1,$2,$3,'incoming',$4,'received',now())",[id,owner,conv,body]);
 await insert(message,first,'Prefiero el color azul');
 assert.deepEqual(await read(second),[]);
 await manage('enable');
 await insert('40000000-0000-4000-8000-000000000002',unlinked,'Prefiero el color verde');
 assert.deepEqual(await read(unlinked),[]);
 const m2='40000000-0000-4000-8000-000000000003';
 await insert(m2,first,'Prefiero el color azul');
 assert.deepEqual(await read(second),[{key:'color',value:'azul'}]);
 await db.query("UPDATE omni_messages SET body='Prefiero el color rojo' WHERE id=$1",[m2]);
 assert.deepEqual(await read(second),[{key:'color',value:'rojo'}]);
 await manage('forget','color');
 await insert('40000000-0000-4000-8000-000000000004',first,'Prefiero el color verde');
 assert.deepEqual(await read(second),[]);
 await manage('allow','color');
 await manage('set','entrega','retiro');
 assert.deepEqual(await read(second),[{key:'entrega',value:'retiro'}]);
 await assert.rejects(manage('set','color','azul',foreign),/inválida/);
 await db.query("UPDATE ai_customer_preferences SET expires_at=now()+interval '2 seconds' WHERE owner_uid=$1",[owner]);
 await db.query('INSERT INTO ai_unified_attention VALUES ($1,true)',[owner]);
 const suggestion='50000000-0000-4000-8000-000000000001',outbox='60000000-0000-4000-8000-000000000001';
 await db.query("INSERT INTO omni_suggestions VALUES ($1,$2,$3,'processing',NULL,NULL,'{}')",[suggestion,owner,second]);
 const context=await q("SELECT omni_suggestion_context_v2($1,$2,$3,'{\"unified_protocol\":2}') x",[owner,first,suggestion]);
 assert.deepEqual(context.preferences,[{key:'entrega',value:'retiro'}]);
 await db.query("UPDATE omni_suggestions SET status='ready' WHERE id=$1",[suggestion]);
 await db.query("INSERT INTO omni_outbox VALUES ($1,$2,$3,'pending',NULL,$4)",[outbox,owner,second,suggestion]);
 await db.exec('SELECT pg_sleep(2.1)');
 assert.equal(await q('SELECT omni_outbox_claim($1,$2) x',[owner,outbox]),null);
 assert.equal(await q('SELECT status x FROM omni_outbox WHERE id=$1',[outbox]),'cancelled');
 assert.deepEqual(await read(second),[]);
 await manage('set','color','verde');
 await db.query('DELETE FROM omni_messages WHERE id=$1',[m2]);
 assert.deepEqual(await read(second),[{key:'color',value:'verde'}]);
 await manage('disable');
 assert.deepEqual(await read(second),[]);
 }finally{await db.close();}
});
