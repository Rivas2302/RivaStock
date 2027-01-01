import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const owner='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';
const profile='00000000-0000-4000-8000-000000000003';
const worker='00000000-0000-4000-8000-000000000004';

// Disposable PostgreSQL contract fixture. Provider execution is not tested here.
test('workspace migrations enforce ownership, policy-bound sessions and organization', async () => {
  const db = new PGlite();
  const q=async (sql,args=[]) => (await db.query(sql,args)).rows;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
      CREATE FUNCTION business_module_enabled(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
      CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE TABLE ai_chats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,
        provider text,title text,last_message_preview text,model_id text,reasoning_effort text,
        created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),
        last_message_at timestamptz DEFAULT now(),provider_session_id text,UNIQUE(user_id,id));
      CREATE TABLE ai_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,chat_id uuid,
        worker_id uuid,status text,idempotency_key uuid,provider text DEFAULT 'codex',cancel_requested_at timestamptz);
      CREATE TABLE ai_chat_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,chat_id uuid,
        job_id uuid,role text,content text,created_at timestamptz DEFAULT now());
      CREATE TABLE ai_agent_profiles(id uuid PRIMARY KEY,owner_uid uuid,name text,goal text,status text,
        model text,effort text,revision integer,updated_at timestamptz DEFAULT now(),UNIQUE(owner_uid,id));
      CREATE TABLE ai_chat_agent_bindings(owner_uid uuid,chat_id uuid,profile_id uuid,PRIMARY KEY(owner_uid,chat_id));
      CREATE TABLE ai_agent_job_snapshots(job_id uuid PRIMARY KEY,owner_uid uuid,profile_id uuid,revision integer,rules jsonb);
      CREATE TABLE ai_commercial_action_links(request_id uuid PRIMARY KEY,owner_uid uuid,profile_id uuid,profile_revision integer);
      CREATE TABLE ai_tool_calls(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,job_id uuid,tool text,ok boolean);
      CREATE TABLE ai_action_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,job_id uuid,chat_id uuid,
        action_key text,params jsonb,action_state text DEFAULT 'pending',expires_at timestamptz DEFAULT now()+interval '30 minutes',
        created_at timestamptz DEFAULT now());
      CREATE TABLE products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,name text,category text,category_id text,
        sale_price numeric,stock integer,min_stock integer,image_url text,images text[],catalog_only boolean,inventory_owner_id uuid);
      CREATE TABLE categories(id uuid PRIMARY KEY,user_id uuid,name text);
      CREATE TABLE inventory_operation_settings(user_id uuid,holdings_enabled boolean);
      CREATE TABLE inventory_holdings(user_id uuid,product_id uuid,inventory_owner_id uuid,active boolean,stock integer);
      CREATE FUNCTION ai_tool_read_impl(uuid,text,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"legacy":true}'::jsonb $$;
      CREATE FUNCTION ai_action_propose(uuid,uuid,uuid,text,jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
        DECLARE r uuid; BEGIN INSERT INTO ai_action_requests(user_id,job_id,chat_id,action_key,params)
          VALUES($1,$2,$3,$4,$5) RETURNING id INTO r; RETURN jsonb_build_object('request_id',r); END $$;
      CREATE FUNCTION ai_agent_commercial_guard(uuid,uuid,uuid,text,text) RETURNS jsonb LANGUAGE sql AS $$
        SELECT '{}'::jsonb $$;
      CREATE TABLE ai_bridge_devices(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
      CREATE TABLE ai_teaching_simulations(id uuid PRIMARY KEY,owner_uid uuid,worker_id uuid,status text,
        lease_until timestamptz,error_code text);
      CREATE FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
        BEGIN UPDATE ai_teaching_simulations SET status='failed',worker_id=NULL WHERE id=$4 AND owner_uid=$2 AND worker_id=$3;
        RETURN '{"ok":true}'::jsonb; END $$;
      CREATE FUNCTION ai_agent_job_guard(text,uuid,uuid,uuid,text DEFAULT NULL) RETURNS jsonb
      LANGUAGE plpgsql AS $$ BEGIN
        IF NOT EXISTS(SELECT 1 FROM ai_jobs WHERE id=$4 AND user_id=$2 AND worker_id=$3 AND status='processing')
          THEN RAISE EXCEPTION 'invalid job'; END IF;
        RETURN '{"restricted":true}'::jsonb;
      END $$;
      CREATE FUNCTION ai_bridge_finish_chat_job_with_actions(uuid,uuid,uuid,boolean,text,text,text,uuid[]) RETURNS jsonb
      LANGUAGE plpgsql AS $$ BEGIN
        UPDATE ai_chats SET provider_session_id=$7 WHERE user_id=$1 AND id=(SELECT chat_id FROM ai_jobs WHERE id=$3);
        RETURN '{"ok":true}'::jsonb;
      END $$;
      CREATE FUNCTION ai_send_chat_message(uuid,text,text,boolean,boolean,text,text,uuid) RETURNS jsonb
      LANGUAGE plpgsql AS $$ DECLARE c uuid; j uuid; BEGIN
        SELECT chat_id,id INTO c,j FROM ai_jobs WHERE user_id=auth.uid() AND idempotency_key=$1;
        IF c IS NULL THEN
          INSERT INTO ai_chats(user_id,provider,title,model_id,reasoning_effort)
            VALUES(auth.uid(),$2,left($3,80),$6,$7) RETURNING id INTO c;
          INSERT INTO ai_jobs(user_id,chat_id,idempotency_key,status) VALUES(auth.uid(),c,$1,'pending') RETURNING id INTO j;
        END IF;
        RETURN jsonb_build_object('chat_id',c,'job',jsonb_build_object('id',j));
      END $$;
    `);
    for (const file of ['20261231190000_ai_workspace_agent_sessions.sql','20261231190100_ai_workspace_chat_organization.sql',
      '20261231190200_ai_workspace_simulation_diagnostics.sql','20261231190300_ai_workspace_chat_compaction.sql',
      '20261231190400_ai_workspace_agent_corrections.sql','20270101090000_ai_workspace_review_deliverables.sql']) {
      await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
    }
    await q("SELECT set_config('test.uid',$1,false)",[owner]);
    await q("INSERT INTO auth.users VALUES($1),($2)",[owner,other]);
    await q("INSERT INTO products(user_id,name,sale_price,stock) VALUES($1,'Auricular A',25000,3),($1,'Auricular B',31000,4),($1,'Auricular C',12000,0),($2,'Auricular ajeno',10000,5)",[owner,other]);
    const search=(args)=>q("SELECT ai_tool_productos_buscar($1,$2::jsonb) r",[owner,JSON.stringify(args)]);
    const filtered=(await search({texto:'Auricular',stock_min:1,precio_max:30000}))[0].r;
    assert.equal(filtered.total,1);
    assert.equal(filtered.items[0].nombre,'Auricular A');
    assert.equal((await search({texto:'Auricular'}))[0].r.legacy,true);
    await q("INSERT INTO inventory_operation_settings VALUES($1,true)",[owner]);
    assert.equal((await search({stock_min:1}))[0].r.total,0);
    await q("INSERT INTO inventory_holdings SELECT user_id,id,NULL,true,2 FROM products WHERE user_id=$1 AND name='Auricular A'",[owner]);
    await assert.rejects(search({stock_min:-1}));
    // Inventory ownership is required by the production join.
    await q("UPDATE products SET inventory_owner_id=$1 WHERE user_id=$1",[owner]);
    await q("UPDATE inventory_holdings SET inventory_owner_id=$1 WHERE user_id=$1",[owner]);
    assert.equal((await search({stock_min:1,precio_max:30000}))[0].r.items[0].stock,2);
    await q("INSERT INTO ai_agent_profiles VALUES($1,$2,'Inventario','Consultar','active','gpt-6-luna','xhigh',1)",[profile,owner]);
    const key='00000000-0000-4000-8000-000000000005';
    const send=()=>q("SELECT ai_workspace_send_new($1,'Consulta',$2,'gpt-6-luna','xhigh') r",[key,profile]);
    const created=(await send())[0].r;
    assert.equal((await send())[0].r.chat_id,created.chat_id);
    const chat=created.chat_id, job=created.job.id;
    await q("UPDATE ai_jobs SET worker_id=$1,status='processing' WHERE id=$2",[worker,job]);
    const call=(await q("INSERT INTO ai_tool_calls(user_id,job_id,tool,ok) VALUES($1,$2,'productos_buscar',true) RETURNING id",[owner,job]))[0].id;
    assert.equal((await q("SELECT ai_tool_save_deliverable($1,$2,'{\"kind\":\"products\",\"items\":[]}') r",[owner,call]))[0].r,true);
    assert.equal((await q("SELECT ai_tool_save_deliverable($1,$2,'{}') r",[other,call]))[0].r,false);
    const propose=()=>q("SELECT ai_action_propose($1,$2,$3,'quote.create','{\"items\":[]}') r",[owner,job,chat]);
    const first=(await propose())[0].r.request_id;
    assert.equal((await propose())[0].r.request_id,first);
    await q("UPDATE ai_action_requests SET action_state='cancelled' WHERE id=$1",[first]);
    assert.equal((await propose())[0].r.request_id,first);
    const message=(await q("INSERT INTO ai_chat_messages(user_id,chat_id,job_id,role,content) VALUES($1,$2,$3,'assistant','Error') RETURNING id",[owner,chat,job]))[0].id;
    const report=()=>q("SELECT ai_workspace_report_issue($1,$2,'Chat','Error de carga','Abrir chat','Carga','Error') r",[chat,message]);
    const issue=(await report())[0].r;
    assert.equal((await report())[0].r,issue);
    await assert.rejects(q("SELECT ai_workspace_report_issue($1,$2,'Chat','Error','token: secreto','Carga','Error')",[chat,message]));
    await q("DELETE FROM ai_chat_messages WHERE id=$1",[message]);
    await q("INSERT INTO ai_agent_job_snapshots VALUES($1,$2,$3,1,'{}')",[job,owner,profile]);
    await q("SELECT ai_agent_session_finish($1,$2,$3,'respuesta','thread-1','{}')",[owner,worker,job]);
    assert.equal((await q('SELECT ai_agent_session_get($1,$2,$3) r',[owner,worker,job]))[0].r,'thread-1');
    await q(`INSERT INTO ai_jobs(user_id,chat_id,status)
      SELECT $1,$2,'completed' FROM generate_series(1,30)`,[owner,chat]);
    await q(`INSERT INTO ai_agent_job_snapshots SELECT id,$1,$2,1,'{}'::jsonb FROM ai_jobs
      WHERE user_id=$1 AND status='completed'`,[owner,profile]);
    await q(`INSERT INTO ai_chat_messages(user_id,chat_id,job_id,role,content,created_at)
      SELECT $1,$2,id,'user','Consulta',now()-row_number() OVER (ORDER BY id)*interval '1 minute'
      FROM ai_jobs WHERE user_id=$1 AND status='completed'`,[owner,chat]);
    const snap=(await q('SELECT ai_workspace_compaction_snapshot($1,$2,$3) r',[owner,worker,job]))[0].r;
    assert.equal(snap.batch.length,18);
    assert.ok(snap.token);
    assert.equal((await q("SELECT ai_workspace_compaction_write($1,$2,$3,$4,'Resumen') r",[owner,worker,job,snap.token]))[0].r,true);
    assert.equal((await q("SELECT ai_workspace_compaction_write($1,$2,$3,$4,'Obsoleto') r",[owner,worker,job,snap.token]))[0].r,false);
    const changed=await q("UPDATE ai_chat_messages SET content='Cambio' WHERE user_id=$1 RETURNING id",[owner]);
    assert.equal(changed.length,30);
    assert.equal((await q('SELECT count(*)::int n FROM ai_workspace_compactions'))[0].n,0);
    await q('INSERT INTO ai_bridge_devices VALUES($1,$2,NULL)',[worker,owner]);
    const sim='00000000-0000-4000-8000-000000000006';
    await q("INSERT INTO ai_teaching_simulations VALUES($1,$2,$3,'processing',now()+interval '1 minute',NULL)",[sim,owner,worker]);
    await assert.rejects(q("SELECT ai_teaching_simulation_fail_diagnostic($1,$2,$3,'private text')",[owner,worker,sim]));
    await q("SELECT ai_teaching_simulation_fail_diagnostic($1,$2,$3,'provider_failed')",[owner,worker,sim]);
    assert.equal((await q('SELECT error_code FROM ai_teaching_simulations WHERE id=$1',[sim]))[0].error_code,'provider_failed');
    await q('UPDATE ai_agent_job_snapshots SET revision=2 WHERE job_id=$1',[job]);
    assert.equal((await q('SELECT ai_agent_session_get($1,$2,$3) r',[owner,worker,job]))[0].r,null);
    await assert.rejects(q("SELECT ai_agent_session_finish($1,$2,$3,'respuesta','thread-1',ARRAY[gen_random_uuid()])",[owner,worker,job]));
    await q("SELECT ai_workspace_chat_organize($1,true,false,'Ventas')",[chat]);
    const page=(await q("SELECT ai_workspace_chat_list('',NULL,NULL,false,0,40) r"))[0].r;
    assert.equal(page.chats[0].pinned,true);
    assert.equal(page.chats[0].project,'Ventas');
    assert.deepEqual(page.projects,['Ventas']);
    await q("UPDATE ai_jobs SET status='completed' WHERE id=$1",[job]);
    const correction=(await q("SELECT ai_workspace_agent_correction('save',$1,1,'Consultar stock actual',NULL) r",[chat]))[0].r;
    assert.equal(correction.profile.goal,'Consultar stock actual');
    assert.equal(correction.history[0].previous_goal,'Consultar');
    await assert.rejects(q("SELECT ai_workspace_agent_correction('save',$1,1,'Otra regla',NULL)",[chat]));
    await assert.rejects(q("SELECT ai_workspace_agent_correction('save',$1,2,$2,NULL)",[chat,'Consultar stock\nConsultar stock']));
    await assert.rejects(q("SELECT ai_workspace_agent_correction('save',$1,2,$2,NULL)",[chat,'Llamar al 1234567890']));
    const restored=(await q("SELECT ai_workspace_agent_correction('restore',$1,2,NULL,$2) r",[chat,correction.history[0].id]))[0].r;
    assert.equal(restored.profile.goal,'Consultar');
    assert.equal(restored.profile.revision,3);
    const resumed=(await q("INSERT INTO ai_jobs(user_id,chat_id,worker_id,status) VALUES($1,$2,$3,'processing') RETURNING id",[owner,chat,worker]))[0].id;
    await q("INSERT INTO ai_agent_job_snapshots VALUES($1,$2,$3,3,'{}')",[resumed,owner,profile]);
    assert.equal((await q('SELECT ai_agent_session_history($1,$2,$3) r',[owner,worker,resumed]))[0].r.length,24);
    await q("UPDATE ai_agent_job_snapshots SET rules='{\"changed\":true}' WHERE job_id=$1",[resumed]);
    assert.deepEqual((await q('SELECT ai_agent_session_history($1,$2,$3) r',[owner,worker,resumed]))[0].r,[]);
    await q("UPDATE ai_jobs SET status='completed' WHERE id=$1",[resumed]);
    await q("SELECT ai_workspace_chat_organize($1,true,true,'Ventas')",[chat]);
    assert.equal((await q("SELECT ai_workspace_chat_list('',NULL,NULL,true,0,40) r"))[0].r.chats.length,1);
    await q("SELECT set_config('test.uid',$1,false)",[other]);
    assert.equal((await q("SELECT ai_workspace_chat_list('',NULL,NULL,true,0,40) r"))[0].r.chats.length,0);
    await assert.rejects(q("SELECT ai_workspace_chat_organize($1,false,false,NULL)",[chat]));
    await assert.rejects(q("SELECT ai_workspace_agent_correction('list',$1)",[chat]));
    await assert.rejects(send());
    // A general chat can recover its own history even without a provider session.
    await q("SELECT set_config('test.uid',$1,false)",[owner]);
    await db.exec(`CREATE OR REPLACE FUNCTION ai_agent_job_guard(text,uuid,uuid,uuid,text DEFAULT NULL)
      RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM ai_jobs WHERE id=$4 AND user_id=$2 AND worker_id=$3 AND status='processing')
        THEN RAISE EXCEPTION 'invalid job'; END IF;
      RETURN '{"restricted":false}'::jsonb; END $$;`);
    const general=(await q("INSERT INTO ai_chats(user_id,provider,title) VALUES($1,'codex','General') RETURNING id",[owner]))[0].id;
    const previous=(await q("INSERT INTO ai_jobs(user_id,chat_id,status) VALUES($1,$2,'completed') RETURNING id",[owner,general]))[0].id;
    const current=(await q("INSERT INTO ai_jobs(user_id,chat_id,worker_id,status) VALUES($1,$2,$3,'processing') RETURNING id",[owner,general,worker]))[0].id;
    await q("INSERT INTO ai_chat_messages(user_id,chat_id,job_id,role,content) VALUES($1,$2,$3,'user','Consulta anterior')",[owner,general,previous]);
    assert.deepEqual((await q('SELECT ai_workspace_general_history($1,$2,$3) r',[owner,worker,current]))[0].r,
      [{role:'user',content:'Consulta anterior'}]);
    await assert.rejects(q('SELECT ai_workspace_general_history($1,$2,$3)',[other,worker,current]));
  } finally { await db.close(); }
});
