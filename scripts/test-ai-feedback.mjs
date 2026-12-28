import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('feedback is idempotent, scoped and never activates a policy', async () => {
  const db = new PGlite();
  const owner = '10000000-0000-4000-8000-000000000001';
  const other = '10000000-0000-4000-8000-000000000002';
  const suggestion = '20000000-0000-4000-8000-000000000001';
  const call = async (action, id = null, reason = null) =>
    (await db.query('SELECT ai_suggestion_feedback_manage($1,$2,$3) AS value', [action,id,reason])).rows[0].value;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION public.prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT current_setting('test.uid',true)::uuid $$;
      CREATE FUNCTION omni_owner_for(text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT auth.uid() $$;
      CREATE TABLE omni_agent_training_turns(owner_uid uuid,instruction text,status text DEFAULT 'queued');
      CREATE FUNCTION omni_training_manage(text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      CREATE TABLE omni_suggestions(id uuid PRIMARY KEY,owner_uid uuid,status text,answer text,sources jsonb);
      INSERT INTO auth.users VALUES ('${owner}'),('${other}');
      INSERT INTO omni_suggestions VALUES ('${suggestion}','${owner}','ready','Respuesta sintética','{}');
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228211000_ai_suggestion_feedback.sql', import.meta.url), 'utf8'));
    await db.exec(`SET test.uid='${owner}';`);
    await call('record',suggestion,'corregir');
    await call('record',suggestion,'corregir');
    assert.equal((await call('list'))[0].total,1);
    assert.equal((await call('context',suggestion)).answer,'Respuesta sintética');
    await assert.rejects(call('record',suggestion,'invalid'), /Motivo inválido/);
    await db.exec(`SET test.uid='${other}';`);
    await assert.rejects(call('record',suggestion,'corregir'), /Sugerencia inválida/);
    await assert.rejects(call('context',suggestion), /Sugerencia inválida/);
    assert.deepEqual(await call('list'),[]);
    await db.exec(`SET test.uid='${owner}';`);
    await call('dismiss',suggestion);
    assert.deepEqual(await call('list'),[]);
    await db.exec(`UPDATE omni_suggestions SET sources='{"stockQuery":"Busco auriculares"}' WHERE id='${suggestion}';`);
    const second='20000000-0000-4000-8000-000000000002';
    await db.exec(`INSERT INTO omni_suggestions VALUES ('${second}','${owner}','ready','Otra respuesta','{"stockQuery":"Busco auriculares"}');`);
    await call('record',second,'vencida');
    assert.equal((await call('list'))[0].topic,'producto');
    await call('snooze',second,'vencida');
    assert.deepEqual(await call('list'),[]);
    await call('silence',second,'vencida');
    assert.deepEqual(await call('silenced'),[{reason:'vencida',topic:'producto'}]);
    await call('unsilence',null,'vencida:producto');
    assert.deepEqual(await call('silenced'),[]);
  } finally { await db.close(); }
});
