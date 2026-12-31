import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('position compaction preserves recent messages, rejects stale writes and rebuilds after edits', async () => {
  const db=new PGlite();
  const owner='10000000-0000-4000-8000-000000000001', other='10000000-0000-4000-8000-000000000002';
  const conversation='20000000-0000-4000-8000-000000000001', worker='30000000-0000-4000-8000-000000000001',
    suggestion='40000000-0000-4000-8000-000000000001';
  const compact=async(action='read',token=null,summary=null,uid=owner)=>
    (await db.query('SELECT ai_conversation_compact($1,$2,$3,$4,$5,$6) AS result',
      [action,uid,worker,suggestion,token,summary])).rows[0].result;
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION prevent_suspended_business_writes() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
      CREATE TABLE omni_conversations(owner_uid uuid,id uuid,control text,version bigint,PRIMARY KEY(owner_uid,id));
      CREATE TABLE omni_suggestions(owner_uid uuid,id uuid,conversation_id uuid,version bigint);
      CREATE TABLE ai_bridge_devices(id uuid,user_id uuid,revoked_at timestamptz);
      CREATE TABLE omni_messages(owner_uid uuid,conversation_id uuid,id uuid PRIMARY KEY,occurred_at timestamptz,
        direction text,body text,status text);
      CREATE TABLE ai_document_source_grants(owner_uid uuid);
      CREATE TABLE ai_teaching_assignments(owner_uid uuid);
      INSERT INTO omni_conversations VALUES ('${owner}','${conversation}','suggest',1);
      INSERT INTO omni_suggestions VALUES ('${owner}','${suggestion}','${conversation}',1);
      INSERT INTO ai_bridge_devices VALUES ('${worker}','${owner}',NULL);
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261228217000_ai_conversation_compaction.sql',import.meta.url),'utf8'));
    await db.exec(`INSERT INTO omni_messages
      SELECT '${owner}','${conversation}',('50000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
      '2026-01-01'::timestamptz+n*interval '1 minute',CASE WHEN n%2=0 THEN 'outgoing' ELSE 'incoming' END,
      'Mensaje '||n,'sent' FROM generate_series(1,100) n;`);
    const first=await compact();
    assert.equal(first.batch.length,32);
    assert.equal(first.batch[0].text,'Mensaje 1');
    assert.equal(first.batch[31].text,'Mensaje 32');
    assert.equal(await compact('read',null,null,other).then(()=>false,()=>true),true);
    assert.equal((await compact('write','00000000000000000000000000000000','No vigente')).stored,false);
    assert.equal((await compact('write',first.token,'Resumen 1')).stored,true);
    assert.equal((await compact('write',first.token,'Doble escritura')).stored,false);
    const second=await compact();
    assert.equal(second.summary,'Resumen 1'); assert.equal(second.batch[0].text,'Mensaje 33');
    assert.equal((await compact('write',second.token,'Resumen 2')).stored,true);
    const third=await compact();
    assert.equal(third.batch.length,24); assert.equal(third.batch.at(-1).text,'Mensaje 88');
    assert.equal((await compact('write',third.token,'Resumen 3')).stored,true);
    assert.equal((await compact()).batch.length,0);
    await db.exec(`UPDATE omni_messages SET body='Editado' WHERE id='50000000-0000-4000-8000-000000000001'`);
    const rebuilt=await compact(); assert.equal(rebuilt.summary,''); assert.equal(rebuilt.batch[0].text,'Editado');
    assert.equal((await compact('write',rebuilt.token,'Resumen editado')).stored,true);
    await db.exec(`INSERT INTO omni_messages VALUES ('${owner}','${conversation}',
      '50000000-0000-4000-8000-000000000999','2025-12-31','incoming','Llegó tarde','received')`);
    assert.equal((await compact()).batch[0].text,'Llegó tarde');
    const beforeRevoke=await compact();
    assert.equal((await compact('write',beforeRevoke.token,'Resumen tardío')).stored,true);
    await db.exec(`INSERT INTO ai_document_source_grants VALUES ('${owner}');
      DELETE FROM ai_document_source_grants WHERE owner_uid='${owner}'`);
    assert.equal((await compact()).summary,'');
    await db.exec(`UPDATE omni_conversations SET control='human'`);
    assert.equal(await compact(),null);
  } finally {await db.close();}
});
