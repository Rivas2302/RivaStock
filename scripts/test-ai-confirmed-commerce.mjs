import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('commercial proposals require current authority, unchanged prices and one owner confirmation',async()=>{
 const db=new PGlite();
 const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',
 customer='20000000-0000-4000-8000-000000000001',product='30000000-0000-4000-8000-000000000001',
 profile='40000000-0000-4000-8000-000000000001',chat='50000000-0000-4000-8000-000000000001',
 job='60000000-0000-4000-8000-000000000001';
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.x;
 const scope=(rev,keys)=>q('SELECT ai_agent_action_scope_manage($1,$2,$3) x',[profile,rev,keys]);
 const preview=(kind='quote.create',items=[{product_id:product,quantity:2}])=>
   q('SELECT ai_action_preview($1,$2,$3) x',[owner,kind,{customer_id:customer,items,valid_days:15}]);
 const propose=async(kind='quote.create')=>q('SELECT ai_agent_commercial_propose($1,$2,$3,$4,$5,$6) x',
   [owner,other,job,chat,kind,{customer_id:customer,items:[{product_id:product,quantity:2}],valid_days:15}]);
 const confirm=id=>q('SELECT ai_action_confirm($1) x',[id]);
 try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
 CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
 CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE sql STABLE AS $$ SELECT $$;
 CREATE FUNCTION business_module_enabled(uuid,text) RETURNS bool LANGUAGE sql AS $$ SELECT true $$;
 CREATE FUNCTION has_permission(uuid,text,text) RETURNS bool LANGUAGE sql AS $$ SELECT true $$;
 CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
 CREATE FUNCTION lock_inventory_products(uuid,uuid[]) RETURNS void LANGUAGE sql AS $$ SELECT $$;
 CREATE TABLE ai_agent_profiles(id uuid PRIMARY KEY,owner_uid uuid,revision int,status text,tools text[],updated_at timestamptz,UNIQUE(owner_uid,id));
 CREATE TABLE ai_agent_capabilities(name text PRIMARY KEY,description text,module text,risk text);
 CREATE TABLE ai_agent_job_snapshots(owner_uid uuid,profile_id uuid);
 CREATE TABLE ai_chat_agent_bindings(owner_uid uuid,profile_id uuid,chat_id uuid);
 CREATE TABLE ai_actions_catalog(action_key text PRIMARY KEY,description text,parameters_schema jsonb,requires_confirmation bool,module text,kind text,undoable bool);
 CREATE TABLE ai_action_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,action_key text,params jsonb,draft_content jsonb,
   chat_id uuid,action_state text DEFAULT 'pending',expires_at timestamptz,result jsonb,executed_at timestamptz,updated_at timestamptz);
 CREATE TABLE collaborators(user_uid uuid,revoked_at timestamptz);
 CREATE TABLE customers(id uuid PRIMARY KEY,user_id uuid,name text,phone text,email text);
 CREATE TABLE products(id uuid PRIMARY KEY,user_id uuid,name text,sale_price numeric,stock int,catalog_only bool,inventory_owner_id uuid);
 CREATE TABLE inventory_operation_settings(user_id uuid,holdings_enabled bool);
 CREATE TABLE inventory_holdings(user_id uuid,product_id uuid,inventory_owner_id uuid,active bool,stock int);
 CREATE TABLE quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,number text,client_id text,client_name text,
   client_phone text,client_email text,items jsonb,subtotal numeric,discount numeric,total numeric,status text,valid_days int,expires_at timestamptz,notes text);
 CREATE TABLE orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,date date,customer_name text,customer_phone text,
   customer_email text,customer_address text,items jsonb,total numeric,status text,is_read bool,delivery_method text);
 CREATE FUNCTION ai_agent_profile_manage(text,uuid,jsonb,int) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
 CREATE FUNCTION ai_agent_job_guard(text,uuid,uuid,uuid,text) RETURNS jsonb LANGUAGE sql AS
   $$ SELECT jsonb_build_object('restricted',true,'id','${profile}','revision',(SELECT revision FROM ai_agent_profiles WHERE id='${profile}')) $$;
 CREATE FUNCTION ai_action_preview(uuid,text,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb $$;
 CREATE FUNCTION ai_action_confirm(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"legacy":true}'::jsonb $$;
 CREATE FUNCTION ai_action_propose(p_owner uuid,p_job uuid,p_chat uuid,p_action text,p_params jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
 DECLARE v jsonb; req uuid; BEGIN
 v:=ai_action_preview(p_owner,p_action,p_params);
 INSERT INTO ai_action_requests(user_id,action_key,params,draft_content,chat_id,expires_at)
 VALUES(p_owner,p_action,p_params,jsonb_build_object('after',v->'despues','count',v->'cantidad'),p_chat,now()+interval '30 minutes') RETURNING id INTO req;
 RETURN jsonb_build_object('request_id',req); END $$;
 INSERT INTO auth.users VALUES ('${owner}'),('${other}');
 INSERT INTO ai_agent_profiles VALUES ('${profile}','${owner}',1,'active','{}',now());
 INSERT INTO ai_chat_agent_bindings VALUES ('${owner}','${profile}','${chat}');
 INSERT INTO customers VALUES ('${customer}','${owner}','Cliente de prueba','','');
 INSERT INTO products VALUES ('${product}','${owner}','S20 azul',25000,5,false,NULL);
 SET test.uid='${owner}';
 `);
 await db.exec(await readFile(new URL('../supabase/migrations/20261228219000_ai_confirmed_commerce.sql',import.meta.url),'utf8'));
 await assert.rejects(propose(),/no autorizada/);
 await scope(1,['quote.create','order.create']);
 await db.exec("UPDATE ai_agent_profiles SET status='active'");
 const v=await preview();assert.equal(v.despues.total,50000);assert.equal(v.despues.items[0].productName,'S20 azul');
 await assert.rejects(preview('quote.create',[{product_id:product,quantity:6}]),/Stock insuficiente/);
 await assert.rejects(preview('quote.create',[{product_id:product,quantity:1},{product_id:product,quantity:1}]),/repetido/);
 const first=await propose();assert.equal(await q('SELECT count(*)::int x FROM quotes'),0);
 await db.exec('UPDATE products SET sale_price=26000');
 await assert.rejects(confirm(first.request_id),/datos cambiaron/);
 const second=await propose();const result=await confirm(second.request_id);
 assert.equal(result.ok,true);assert.deepEqual(await confirm(second.request_id),result);
 assert.equal(await q('SELECT count(*)::int x FROM quotes'),1);
 const order=await propose('order.create');
 await db.exec("UPDATE ai_agent_profiles SET status='paused'");
 await assert.rejects(confirm(order.request_id),/agente cambió/);
 await db.exec("UPDATE ai_agent_profiles SET status='active'");
 const placed=await confirm(order.request_id);assert.equal(placed.ok,true);
 assert.equal(await q('SELECT stock x FROM products'),5);assert.equal(await q('SELECT count(*)::int x FROM orders'),1);
 await db.exec(`SET test.uid='${other}'`);await assert.rejects(confirm(second.request_id),/inválida/);
 }finally{await db.close();}
});
