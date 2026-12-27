import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('Bridge control enforces ownership, closed commands and busy update guard', async () => {
  const db = new PGlite();
  const owner = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const device = '33333333-3333-4333-8333-333333333333';
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        'SELECT nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
      CREATE TABLE public.collaborators(user_uid uuid, revoked_at timestamptz);
      CREATE TABLE public.ai_bridge_devices(id uuid PRIMARY KEY, user_id uuid, revoked_at timestamptz);
      CREATE TABLE public.ai_jobs(user_id uuid, worker_id uuid, status text);
      CREATE FUNCTION public.business_require_module(uuid,text) RETURNS void LANGUAGE sql AS 'SELECT pg_sleep(0)';
      CREATE FUNCTION public.ai_bridge_worker(text,uuid,uuid,uuid,jsonb) RETURNS jsonb
        LANGUAGE sql AS 'SELECT jsonb_build_object(''ready'', true)';
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261227170000_ai_bridge_control.sql', import.meta.url), 'utf8'));
    await db.query('INSERT INTO ai_bridge_devices VALUES ($1,$2,NULL)', [device, owner]);
    await db.exec('SET ROLE authenticated');
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [other]);
    await assert.rejects(db.query('SELECT ai_bridge_control_request($1,$2)', [device, 'pause']));
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [owner]);
    await assert.rejects(db.query('SELECT ai_bridge_control_request($1,$2)', [device, 'run-command']));
    await assert.rejects(db.query('SELECT ai_bridge_control_request($1,$2,$3)', [device, 'profile', '"invalid"']));
    const requested = await db.query('SELECT ai_bridge_control_request($1,$2,$3) AS id', [device, 'profile', '"savings"']);
    const id = requested.rows[0].id;
    await assert.rejects(db.query('SELECT ai_bridge_control_request($1,$2)', [device, 'restart']));
    await assert.rejects(db.query('SELECT ai_bridge_control_sync($1,$2,$3)', [owner, device, '{}']));
    await db.exec('RESET ROLE; SET ROLE service_role');
    const synced = await db.query('SELECT ai_bridge_control_sync($1,$2,$3,$4) AS value', [owner, device, '{}', id]);
    assert.equal(synced.rows[0].value.profile, 'savings');
    assert.equal(synced.rows[0].value.autoUpdate, false);
    assert.equal(synced.rows[0].value.command, null);
    await db.exec('RESET ROLE; SET ROLE authenticated');
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [owner]);
    const stopRequest = await db.query('SELECT ai_bridge_control_request($1,$2) AS id', [device, 'stop']);
    await db.exec('RESET ROLE; SET ROLE service_role');
    const stopCommand = await db.query('SELECT ai_bridge_control_sync($1,$2,$3) AS value', [owner, device, '{}']);
    assert.equal(stopCommand.rows[0].value.command.action, 'stop');
    await db.query('SELECT ai_bridge_control_sync($1,$2,$3,$4)', [owner, device, '{}', stopRequest.rows[0].id]);
    await db.exec('RESET ROLE');
    await db.query('INSERT INTO ai_jobs VALUES ($1,$2,$3)', [owner, device, 'processing']);
    const busy = await db.query('SELECT ai_bridge_prepare_update($1,$2) AS value', [owner, device]);
    assert.equal(busy.rows[0].value.ready, false);
  } finally { await db.close(); }
});
