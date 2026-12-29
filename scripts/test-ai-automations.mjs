import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('internal automation produces idempotent weekly and threshold reports without cross-tenant data',async()=>{
  const db=new PGlite();
  const own='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
  const product='20000000-0000-4000-8000-000000000001';
  const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION public.prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION omni_owner_for(action text) RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION business_module_enabled(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT coalesce(current_setting('test.denied_module',true),'')<>$2 $$;
      CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE plpgsql STABLE AS
        $$ BEGIN IF current_setting('test.suspended',true)='true' THEN RAISE EXCEPTION 'Suspendido'; END IF; RETURN; END $$;
      CREATE FUNCTION ai_tool_read_impl(uuid,text,jsonb) RETURNS jsonb LANGUAGE sql STABLE AS
        $$ SELECT jsonb_build_object('total_vendido',123,'periodo',$3) $$;
      CREATE TABLE products(id uuid PRIMARY KEY,user_id uuid,name text,stock integer);
      INSERT INTO auth.users VALUES ('${own}'),('${other}');
      INSERT INTO products VALUES ('${product}','${own}','Auricular',2),(gen_random_uuid(),'${other}','Privado',0);
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228215000_ai_internal_automations.sql',import.meta.url),'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261228231000_ai_automation_weekly_recovery.sql',import.meta.url),'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261228232000_ai_automation_sales_permission.sql',import.meta.url),'utf8'));
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    const manage=async(action,id=null,data=null,revision=null)=>(await q(
      'SELECT ai_internal_automation_manage($1,$2,$3::jsonb,$4) AS data',
      [action,id,data?JSON.stringify(data):null,revision]))[0].data;
    const base={name:'Informe',kind:'weekly_sales',timezone:'America/Argentina/Buenos_Aires',weekday:1,hour:9,threshold:3};
    const first=(await manage('create',null,base)).items[0];
    assert.equal(first.active,false);
    const second=(await manage('create',null,{...base,name:'Stock',kind:'low_stock'})).items.find(a=>a.kind==='low_stock');
    assert.equal((await manage('preview',second.id)).total,1);
    await assert.rejects(manage('edit',first.id,base,999),/cambió/);
    await assert.rejects(manage('activate',first.id,null,first.revision),/programador/);
    await db.exec(`SET test.uid='${other}';`);
    await assert.rejects(manage('history',first.id),/inválida/);
    await db.exec(`RESET ROLE; UPDATE ai_internal_automations SET active=true; UPDATE ai_internal_automations SET activated_at='2026-12-28T12:00:00Z'`);
    const tick=async(time)=>(await q('SELECT ai_internal_automation_tick($1::timestamptz) AS n',[time]))[0].n;
    assert.equal(await tick('2026-12-28T13:00:00Z'),2);
    assert.equal(await tick('2026-12-28T13:05:00Z'),0);
    await q('UPDATE products SET stock=4 WHERE id=$1',[product]);
    assert.equal(await tick('2026-12-28T13:10:00Z'),0);
    await q('UPDATE products SET stock=1 WHERE id=$1',[product]);
    assert.equal(await tick('2026-12-28T13:15:00Z'),1);
    assert.equal(await tick('2027-01-04T13:00:00Z'),1);
    // A missed Monday is recovered on Tuesday using Monday's report window.
    assert.equal(await tick('2027-01-19T13:00:00Z'),1);
    const recovered=(await q("SELECT result FROM ai_internal_automation_runs WHERE event_key='week:2027-01-18'"))[0].result;
    assert.deepEqual(recovered.periodo,{desde:'2027-01-11',hasta:'2027-01-17'});
    assert.equal(await tick('2027-01-20T13:00:00Z'),0);
    // The next Monday before the configured hour is not due yet.
    assert.equal(await tick('2027-01-25T11:59:00Z'),0);
    // A newly activated schedule never generates a report for an earlier due date.
    await q("UPDATE ai_internal_automations SET activated_at='2027-02-03T12:00:00Z' WHERE id=$1",[first.id]);
    assert.equal(await tick('2027-02-03T13:00:00Z'),0);
    assert.equal(await tick('2027-02-08T13:00:00Z'),1);
    assert.equal((await q('SELECT count(*)::int AS n FROM ai_internal_automation_runs WHERE owner_uid=$1',[own]))[0].n,6);
    assert.equal((await q('SELECT count(*)::int AS n FROM ai_internal_automations WHERE last_error IS NOT NULL'))[0].n,0);
    await db.exec("SET test.suspended='true'");
    assert.equal(await tick('2027-01-11T13:00:00Z'),0);
    assert.equal((await q('SELECT count(*)::int AS n FROM ai_internal_automations WHERE last_error IS NOT NULL'))[0].n,2);
    await db.exec("RESET test.suspended");
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    assert.equal((await manage('history',second.id)).length,2);
    const edited=await manage('edit',second.id,{...base,name:'Stock nuevo',kind:'low_stock',threshold:4},second.revision);
    assert.equal(edited.items.find(a=>a.id===second.id).active,false);
    await db.exec('RESET ROLE');
    // A skipped local hour in spring and a repeated hour in autumn each produce one report.
    await q("UPDATE ai_internal_automations SET timezone='America/New_York',weekday=0,hour=2,last_period=NULL,retry_after=NULL,activated_at='2026-03-01T00:00:00Z' WHERE id=$1",[first.id]);
    assert.equal(await tick('2026-03-08T07:30:00Z'),1);
    assert.equal(await tick('2026-03-08T07:45:00Z'),0);
    await q('UPDATE ai_internal_automations SET hour=1 WHERE id=$1',[first.id]);
    assert.equal(await tick('2026-11-01T05:30:00Z'),0);
    assert.equal(await tick('2026-11-01T06:30:00Z'),1);
    assert.equal(await tick('2026-11-01T06:45:00Z'),0);
    await db.exec("SET test.denied_module='sales'");
    assert.equal(await tick('2026-11-08T06:30:00Z'),0);
    assert.ok((await q('SELECT last_error FROM ai_internal_automations WHERE id=$1',[first.id]))[0].last_error);
    await db.exec('SET ROLE authenticated');
    await assert.rejects(manage('preview',first.id),/Sin acceso a Ventas/);
    await db.exec('RESET ROLE');
    await db.exec('RESET test.denied_module');
    assert.equal(await tick('2026-11-08T06:46:00Z'),1);
  } finally {await db.close();}
});
