import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('legacy FAQ preview and import are scoped, atomic and idempotent', async () => {
  const db = new PGlite();
  const query = async (sql, args = []) => (await db.query(sql,args)).rows;
  const own = '10000000-0000-4000-8000-000000000001';
  const other = '10000000-0000-4000-8000-000000000002';
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION public.prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE FUNCTION omni_owner_for(action text) RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT CASE WHEN current_setting('test.readonly',true)='yes' THEN NULL ELSE nullif(current_setting('test.uid',true),'')::uuid END $$;
      CREATE TABLE omni_settings(owner_uid uuid PRIMARY KEY,agent_faq jsonb,agent_greeting text,agent_fallback text);
      CREATE TABLE omni_agent_training_turns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_uid uuid,
        instruction text,proposal text,reply text,status text,UNIQUE(owner_uid,id));
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228212000_ai_legacy_import.sql',import.meta.url),'utf8'));
    await query('INSERT INTO omni_settings VALUES ($1,$2,$3,$4)',[own,JSON.stringify([
      {question:'¿Abren los lunes?',answer:'Sí'},
      {question:'¿Abren los lunes?',answer:'Sí'},
      {question:'¿Hay envío?',answer:'Sí'},
      {question:'¿Hay envío?',answer:'No'},
      {question:'',answer:'x'},
    ]),'Hola','¿Qué necesitás?']);
    await query('INSERT INTO omni_settings VALUES ($1,$2,NULL,NULL)',[other,JSON.stringify([{question:'Secreto',answer:'Privado'}])]);
    await db.exec(`SET ROLE authenticated; SET test.uid='${own}';`);
    const preview = async () => (await query('SELECT ai_legacy_import_preview() AS data'))[0].data;
    const rows = await preview();
    assert.deepEqual(rows.filter(x=>x.origin==='faq').map(x=>x.state),['review','duplicate','conflict','conflict','omitted']);
    assert.equal(rows.some(x=>x.question==='Secreto'),false);
    assert.ok(rows.some(x=>x.origin==='greeting' && x.state==='kept_in_settings'));
    const key = rows[0].key;
    const apply = keys => query('SELECT ai_legacy_import_apply($1) AS data',[keys]);
    await assert.rejects(apply([key,rows[2].key]),/requiere revisión/);
    assert.equal((await apply([key]))[0].data.length,1);
    assert.equal((await apply([key]))[0].data.length,0);
    assert.equal((await preview())[0].state,'already_imported');
    await db.exec("SET test.readonly='yes'");
    await assert.rejects(preview(),/Sin permiso/);
    await assert.rejects(apply([key]),/Sin permiso/);
    await db.exec(`SET test.readonly='no'; SET test.uid='${other}';`);
    await assert.rejects(apply([key]),/requiere revisión/);
    await db.exec('RESET ROLE');
    const saved = await query('SELECT status,proposal FROM omni_agent_training_turns');
    assert.equal(saved.length,1); assert.equal(saved[0].status,'proposed');
    assert.match(saved[0].proposal,/¿Abren los lunes\?/);
    assert.equal((await query('SELECT count(*)::int AS n FROM ai_legacy_imports'))[0].n,1);
  } finally { await db.close(); }
});
