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
      CREATE FUNCTION business_module_enabled(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
      CREATE FUNCTION business_require_active(uuid) RETURNS void LANGUAGE plpgsql STABLE AS
        $$ BEGIN IF current_setting('test.suspended',true)='true' THEN RAISE EXCEPTION 'Suspendido'; END IF; RETURN; END $$;
      CREATE FUNCTION ai_tool_read_impl(uuid,text,jsonb) RETURNS jsonb LANGUAGE sql STABLE AS
        $$ SELECT jsonb_build_object('total_vendido',123,'periodo',$3) $$;
      CREATE TABLE products(id uuid PRIMARY KEY,user_id uuid,name text,stock integer);
      INSERT INTO auth.users VALUES ('${own}'),('${other}');
      INSERT INTO products VALUES ('${product}','${own}','Auricular',2),(gen_random_uuid(),'${other}','Privado',0);
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228215000_ai_internal_automations.sql',import.meta.url),'utf8'));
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
    await db.exec('RESET ROLE; UPDATE ai_internal_automations SET active=true');
    const tick=async(time)=>(await q('SELECT ai_internal_automation_tick($1::timestamptz) AS n',[time]))[0].n;
    assert.equal(await tick('2026-12-28T13:00:00Z'),2);
    assert.equal(await tick('2026-12-28T13:05:00Z'),0);
    await q('UPDATE products SET stock=4 WHERE id=$1',[product]);
    assert.equal(await tick('2026-12-28T13:10:00Z'),0);
    await q('UPDATE products SET stock=1 WHERE id=$1',[product]);
    assert.equal(await tick('2026-12-28T13:15:00Z'),1);
    assert.equal(await tick('2027-01-04T13:00:00Z'),1);
    assert.equal((await q('SELECT count(*)::int AS n FROM ai_internal_automation_runs WHERE owner_uid=$1',[own]))[0].n,4);
    assert.equal((await q('SELECT count(*)::int AS n FROM ai_internal_automations WHERE last_error IS NOT NULL'))[0].n,0);
    await db.exec("SET test.suspended='true'");
    assert.equal(await tick('2027-01-11T13:00:00Z'),0);
    assert.equal((await q('SELECT count(*)::int AS n FROM ai_internal_automations WHERE last_error IS NOT NULL'))[0].n,2);
    await db.exec("RESET test.suspended");
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    assert.equal((await manage('history',second.id)).length,2);
    const edited=await manage('edit',second.id,{...base,name:'Stock nuevo',kind:'low_stock',threshold:4},second.revision);
    assert.equal(edited.items.find(a=>a.id===second.id).active,false);
  } finally {await db.close();}
});
