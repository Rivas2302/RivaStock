import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('timing records are tenant scoped and provider acceptance is preserved',async()=>{
  const db=new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE ai_bridge_devices(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
      CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,worker_id uuid,status text,
        lease_until timestamptz,window_started_at timestamptz,conversation_id uuid,version bigint);
      CREATE TABLE omni_conversations(id uuid PRIMARY KEY,owner_uid uuid,control text,version bigint);
      CREATE TABLE omni_outbox(id uuid PRIMARY KEY,owner_uid uuid,status text,auto_suggestion_id uuid);
    `);
    const sql=await readFile(new URL('../supabase/migrations/20270101223354_omni_adaptive_performance.sql',import.meta.url),'utf8');
    await db.exec(sql);
    const owner='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
    const worker='20000000-0000-4000-8000-000000000001',id='30000000-0000-4000-8000-000000000001';
    const outbox='40000000-0000-4000-8000-000000000001';
    await db.query('INSERT INTO ai_bridge_devices VALUES($1,$2,NULL)',[worker,owner]);
    const conversation='50000000-0000-4000-8000-000000000001';
    await db.query("INSERT INTO omni_conversations VALUES($1,$2,'suggest',1)",[conversation,owner]);
    await db.query("INSERT INTO omni_suggestions VALUES($1,$2,$3,'processing',now()+interval '1 minute',now(),$4,1)",[id,owner,worker,conversation]);
    const current=async(uid)=> (await db.query('SELECT ai_omni_turn_current($1,$2,$3) AS ok',[uid,worker,id])).rows[0].ok;
    assert.equal(await current(owner),true);
    assert.equal(await current(other),false);
    await db.query('UPDATE omni_conversations SET version=2 WHERE id=$1',[conversation]);
    assert.equal(await current(owner),false);
    await db.query('UPDATE omni_conversations SET version=1 WHERE id=$1',[conversation]);
    const data={stages_ms:{semantic_plan:100,provider:200,raw_message:'private'},provider_usage:{input_tokens:50,secret:'private'},
      inference_calls:2,effort:'adaptive',context_bytes:500};
    const record=async(uid)=> (await db.query('SELECT ai_omni_performance_record($1,$2,$3,$4) AS ok',[uid,worker,id,JSON.stringify(data)])).rows[0].ok;
    assert.equal(await record(other),false);
    assert.equal(await record(owner),true);
    const malformed={stages_ms:{provider:'not-a-number',memory:-1},provider_usage:{input_tokens:'secret'},effort:'secret'};
    const safe=(await db.query('SELECT ai_omni_performance_record($1,$2,$3,$4) AS ok',[owner,worker,id,JSON.stringify(malformed)])).rows[0].ok;
    assert.equal(safe,true);
    await db.query('SELECT ai_omni_performance_record($1,$2,$3,$4)',[owner,worker,id,JSON.stringify(data)]);
    await db.query("INSERT INTO omni_outbox VALUES($1,$2,'sending',$3)",[outbox,owner,id]);
    await db.query("UPDATE omni_outbox SET status='accepted' WHERE id=$1",[outbox]);
    const row=(await db.query('SELECT * FROM omni_turn_performance WHERE suggestion_id=$1',[id])).rows[0];
    assert.deepEqual(row.stages_ms,{semantic_plan:100,provider:200});
    assert.deepEqual(row.usage,{input_tokens:50});
    assert.ok(row.provider_accepted_at);
    assert.equal(row.owner_uid,owner);
    const perms=(await db.query("SELECT has_function_privilege('authenticated','ai_omni_performance_record(uuid,uuid,uuid,jsonb)','EXECUTE') AS allowed")).rows[0];
    assert.equal(perms.allowed,false);
  } finally {await db.close();}
});
