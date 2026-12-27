import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tables = ['omni_conversations', 'omni_messages', 'omni_notes', 'omni_suggestions', 'omni_outbox'];
const migration = new URL('../../../supabase/migrations/20261227162212_omni_inbox_realtime.sql', import.meta.url);
describe('inbox realtime publication migration', () => {
  const db = new PGlite();
  let sql: string;
  beforeAll(async () => {
    sql = await readFile(migration, 'utf8');
    await db.exec('CREATE PUBLICATION supabase_realtime');
    for (const table of tables) {
      await db.exec('CREATE TABLE ' + table + ' (id uuid PRIMARY KEY); ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY');
    }
  });
  afterAll(async () => { await db.close(); });
  it('publishes only the five RLS-enabled inbox tables and can run twice', async () => {
    await db.exec(sql);
    await db.exec(sql);
    const result = await db.query<{tablename: string}>(
      "SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' ORDER BY tablename",
    );
    expect(result.rows.map(r => r.tablename)).toEqual([...tables].sort());
  });
  it('rejects a table without RLS', async () => {
    await db.exec('ALTER TABLE omni_messages DISABLE ROW LEVEL SECURITY');
    await expect(db.exec(sql)).rejects.toThrow('Expected RLS-enabled table public.omni_messages');
    await db.exec('ROLLBACK; ALTER TABLE omni_messages ENABLE ROW LEVEL SECURITY');
  });
});
