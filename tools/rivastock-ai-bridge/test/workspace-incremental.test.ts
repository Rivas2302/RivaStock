import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncWorkspaceFiles } from '../src/workspace.ts';

test('unchanged workspace files and manifest are not rewritten', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rivastock-workspace-test-'));
  const file = { path: 'skills/example.md', content: 'original', updated_at: '' };
  try {
    await syncWorkspaceFiles(root, [file]);
    const target = join(root, 'skills', 'example.md');
    const manifest = join(root, '.rivastock-manifest.json');
    const before = await Promise.all([stat(target), stat(manifest)]);
    await syncWorkspaceFiles(root, [file]);
    const after = await Promise.all([stat(target), stat(manifest)]);
    assert.deepEqual(after.map(s => s.mtimeMs), before.map(s => s.mtimeMs));
    await writeFile(target, 'tampered');
    await syncWorkspaceFiles(root, [file]);
    assert.equal(await readFile(target, 'utf8'), 'original');
    await syncWorkspaceFiles(root, []);
    await assert.rejects(readFile(target));
  } finally { await rm(root, { recursive: true, force: true }); }
});
