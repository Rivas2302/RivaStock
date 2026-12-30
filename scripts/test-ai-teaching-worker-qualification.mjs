import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('teaching worker claims without confusing its result with the table column',async()=>{
  const db=new PGlite();
  const owner='10000000-0000-4000-8000-000000000001', worker='20000000-0000-4000-8000-000000000001',
    id='30000000-0000-4000-8000-000000000001';
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE ai_teaching_simulations(id uuid,owner_uid uuid,worker_id uuid,result jsonb,skill_snapshot jsonb);
      INSERT INTO ai_teaching_simulations VALUES('${id}','${owner}','${worker}','{}','[["guía"]]');
      CREATE FUNCTION ai_teaching_simulation_worker_before_skills(text,uuid,uuid,uuid,jsonb) RETURNS jsonb
      LANGUAGE sql AS $$ SELECT jsonb_build_object('id','${id}') $$;`);
    const old=await readFile(new URL('../supabase/migrations/20261228218000_ai_versioned_skills.sql',import.meta.url),'utf8');
    const definition=old.match(/CREATE FUNCTION public\.ai_teaching_simulation_worker\([\s\S]*?END \$\$;/)?.[0];
    assert.ok(definition);
    await db.exec(definition);
    const claim=async()=> (await db.query('SELECT ai_teaching_simulation_worker($1,$2,$3) AS x',['claim',owner,worker])).rows[0].x;
    await assert.rejects(claim,e=>e.code==='42702');
    await db.exec('ALTER FUNCTION ai_teaching_simulation_worker(text,uuid,uuid,uuid,jsonb) RENAME TO ai_teaching_simulation_worker_before_replay');
    await db.exec(await readFile(new URL('../supabase/migrations/20261229000500_ai_teaching_worker_result_qualification.sql',import.meta.url),'utf8'));
    const fixed=(await db.query('SELECT ai_teaching_simulation_worker_before_replay($1,$2,$3) AS x',['claim',owner,worker])).rows[0].x;
    assert.deepEqual(fixed.skills_by_turn,[['guía']]);
    const other=(await db.query('SELECT ai_teaching_simulation_worker_before_replay($1,$2,$3) AS x',['claim',owner,owner])).rows[0].x;
    assert.deepEqual(other.skills_by_turn,[]);
    const privilege=(await db.query("SELECT has_function_privilege('service_role','ai_teaching_simulation_worker_before_replay(text,uuid,uuid,uuid,jsonb)','execute') AS allowed")).rows[0];
    assert.equal(privilege.allowed,false);
  } finally {await db.close();}
});
