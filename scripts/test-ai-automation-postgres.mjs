import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Executes the deployed scheduler SQL in PostgreSQL with synthetic business
// permissions and previews. This does not certify pg_cron or Supabase Auth.
test('automation SQL recovers a due week, deduplicates and detects stock crossings', async () => {
  const db = new PGlite();
  const read = name => readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
  const query = async (sql, args = []) => (await db.query(sql, args)).rows;
  const owner = '10000000-0000-4000-8000-000000000001';
  const product = '20000000-0000-4000-8000-000000000001';
  const weekly = '30000000-0000-4000-8000-000000000001';
  const stock = '30000000-0000-4000-8000-000000000002';
  try {
    await db.exec(`
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE TABLE public.products(id uuid PRIMARY KEY,user_id uuid,name text,stock integer);
      CREATE FUNCTION public.business_require_active(uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
      CREATE FUNCTION public.business_module_enabled(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION public.ai_internal_automation_preview(uuid,text,integer,date) RETURNS jsonb
        LANGUAGE sql AS $$ SELECT jsonb_build_object('day',$4) $$;
    `);
    const initial = await read('20261228215000_ai_internal_automations.sql');
    const tables = initial.slice(initial.indexOf('CREATE TABLE public.ai_internal_automations'),
      initial.indexOf('ALTER TABLE ai_internal_automations ENABLE'));
    await db.exec(tables);
    await db.exec('ALTER TABLE ai_internal_automations ADD COLUMN activated_at timestamptz');
    const recovery = await read('20261228231000_ai_automation_weekly_recovery.sql');
    const start = recovery.indexOf('CREATE OR REPLACE FUNCTION public.ai_internal_automation_tick');
    const end = recovery.indexOf("NOTIFY pgrst,", start);
    assert.ok(start >= 0 && end > start);
    await db.exec(recovery.slice(start, end));
    await query('INSERT INTO auth.users VALUES($1)', [owner]);
    await query("INSERT INTO products VALUES($1,$2,'S20',5)", [product, owner]);
    await query(`INSERT INTO ai_internal_automations(id,owner_uid,name,kind,timezone,weekday,hour,threshold,active,activated_at)
      VALUES($1,$3,'Semanal','weekly_sales','America/Argentina/Buenos_Aires',1,9,3,true,'2030-01-01'),
      ($2,$3,'Stock','low_stock','America/Argentina/Buenos_Aires',1,9,3,true,'2030-01-01')`, [weekly, stock, owner]);
    const tick = async time => (await query('SELECT ai_internal_automation_tick($1) n', [time]))[0].n;
    const runs = async id => query('SELECT event_key,result FROM ai_internal_automation_runs WHERE automation_id=$1 ORDER BY event_key', [id]);
    assert.equal(await tick('2030-01-08T11:59:00Z'), 1); // Monday at 09:00 local is already due.
    assert.equal((await runs(weekly)).length, 1);
    assert.equal((await runs(stock)).length, 0);
    assert.equal(await tick('2030-01-08T12:00:00Z'), 0);
    await query('UPDATE products SET stock=2 WHERE id=$1', [product]);
    assert.equal(await tick('2030-01-08T12:01:00Z'), 1);
    assert.equal((await runs(stock))[0].result.product_id, product);
    assert.equal(await tick('2030-01-08T12:02:00Z'), 0);
    await query('UPDATE products SET stock=5 WHERE id=$1', [product]);
    await tick('2030-01-08T12:03:00Z');
    await query('UPDATE products SET stock=1 WHERE id=$1', [product]);
    assert.equal(await tick('2030-01-08T12:04:00Z'), 1);
    assert.equal((await runs(stock)).length, 2);
    await query('UPDATE ai_internal_automations SET active=false WHERE id=$1', [weekly]);
    await tick('2030-01-15T12:00:00Z');
    assert.equal((await runs(weekly)).length, 1);
  } finally { await db.close(); }
});
