import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('simulation queue isolates tenants, candidates, cancellation and changed permissions',async()=>{
  const db=new PGlite();
  const own='10000000-0000-4000-8000-000000000001', other='10000000-0000-4000-8000-000000000002';
  const worker='20000000-0000-4000-8000-000000000001', candidate='30000000-0000-4000-8000-000000000001';
  const version='40000000-0000-4000-8000-000000000001';
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION public.prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION omni_owner_for(action text) RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY,owner_uid uuid,proposal text,status text,
        replaces_id uuid,UNIQUE(owner_uid,id));
      CREATE TABLE ai_teaching_versions(owner_uid uuid,teaching_id uuid,id uuid,content text,created_at timestamptz);
      CREATE TABLE ai_teaching_assignments(owner_uid uuid,teaching_id uuid,version_id uuid,destination text);
      CREATE TABLE omni_settings(owner_uid uuid PRIMARY KEY,agent_text_model text);
      CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
      INSERT INTO auth.users VALUES ('${own}'),('${other}');
      INSERT INTO ai_bridge_devices VALUES ('${worker}','${own}',NULL);
      INSERT INTO omni_settings VALUES ('${own}','codex-luna');
      INSERT INTO omni_agent_training_turns VALUES ('${candidate}','${own}','Nueva regla','proposed',NULL);
      INSERT INTO ai_teaching_versions VALUES ('${own}','${version}','${version}','Regla actual',now());
      INSERT INTO ai_teaching_assignments VALUES ('${own}','${version}','${version}','atencion');
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228213000_ai_teaching_simulations.sql',import.meta.url),'utf8'));
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    const manage=(action,id=null,cand=null,questions=null)=>q('SELECT ai_teaching_simulation_manage($1,$2,$3,$4::jsonb) AS data',
      [action,id,cand,questions===null?null:JSON.stringify(questions)]);
    const created=(await manage('create',null,candidate,['Busco auriculares','¿Tenés más?']))[0].data;
    assert.equal(created.model,'codex-luna'); assert.equal(created.source_versions[0].version_id,version);
    await assert.rejects(manage('create',null,candidate,[]),/inválida/);
    await db.exec(`SET test.uid='${other}';`);
    await assert.rejects(manage('get',created.id),/inválida/);
    await assert.rejects(q('SELECT ai_teaching_simulation_worker($1,$2,$3)', ['claim',own,worker]),/permission denied/);
    await db.exec('RESET ROLE');
    const work=(action,owner=own,id=null,result=null)=>q('SELECT ai_teaching_simulation_worker($1,$2,$3,$4,$5::jsonb) AS data',
      [action,owner,worker,id,result===null?null:JSON.stringify(result)]);
    await assert.rejects(work('claim',other),/Worker inválido/);
    const claim=(await work('claim'))[0].data;
    assert.deepEqual(claim.current_rules,['Regla actual']);
    assert.deepEqual(claim.candidate_rules,['Regla actual','Nueva regla']);
    assert.equal((await work('check',own,created.id))[0].data.valid,true);
    assert.equal((await work('claim'))[0].data,null);
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    await manage('cancel',created.id);
    await db.exec('RESET ROLE');
    assert.equal((await work('check',own,created.id))[0].data,null);
    assert.equal((await work('complete',own,created.id,{current:[],candidate:[]}))[0].data,null);
    await db.exec('SET ROLE authenticated');
    const second=(await manage('create',null,candidate,['Hola']))[0].data;
    await db.exec("RESET ROLE; UPDATE omni_agent_training_turns SET proposal='Modificada'");
    assert.equal((await work('claim'))[0].data,null);
    await db.exec('SET ROLE authenticated');
    assert.equal((await manage('get',second.id))[0].data.error_code,'sources_changed');
  } finally { await db.close(); }
});
