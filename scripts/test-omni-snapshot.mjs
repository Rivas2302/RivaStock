import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeCopy, redact, readReplayCases } from '../tools/rivastock-ai-bridge/test/semantic-eval/snapshot.mjs';

test('decodes PostgreSQL copy escapes and redacts contact details', () => {
  assert.equal(decodeCopy('\\N'), null);
  assert.equal(decodeCopy('hola\\nchau\\t\\\\'), 'hola\nchau\t\\');
  assert.equal(redact('mail a@b.com o +54 2302 123456'), 'mail [contacto] o [numero]');
});

test('reads consecutive turns from a private snapshot and rejects mixed owners', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omni-snapshot-test-'));
  try {
    const path = join(dir, 'data.sql');
    const header = 'COPY public.omni_messages (owner_uid, conversation_id, direction, body, occurred_at, status) FROM stdin;';
    const rows = [
      'owner\tconversation\tincoming\tMe interesa el S20\t2026-12-01 12:00:00+00\treceived',
      'owner\tconversation\toutgoing\tHay disponibilidad\t2026-12-01 12:01:00+00\tsent',
      'owner\tconversation\tincoming\tQue vale el envio?\t2026-12-01 12:02:00+00\treceived',
      'owner\tconversation\toutgoing\tRespuesta anterior\t2026-12-01 12:03:00+00\tsent',
    ];
    await writeFile(path, [header,...rows,'\\.'].join('\n'));
    const cases = await readReplayCases(path);
    assert.equal(cases.length, 1);
    assert.equal(cases[0].history.length, 2);
    assert.equal(cases[0].question, 'Que vale el envio?');
    await writeFile(path, [header,...rows,rows[0].replace('owner','other'),'\\.'].join('\n'));
    await assert.rejects(readReplayCases(path), /mas de un negocio/);
  } finally { await rm(dir, {recursive:true,force:true}); }
});
