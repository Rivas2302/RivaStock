import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, open, rm, utimes, writeFile, access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { checkLegacyWorkerLock, LegacyLockError } from '../windows/legacy-lock.mjs';
import { installFromDirectory } from '../windows/bridge-launcher.mjs';

async function fixture() {
  const state = await mkdtemp(join(tmpdir(), 'RivaStock legacy lock - '));
  const lock = join(state, 'worker.lock');
  const target = join(state, 'worker');
  const file = await open(target, 'a');
  await file.close();
  await mkdir(lock);
  const old = new Date(Date.now() - 120_000);
  await utimes(lock, old, old);
  return { state, lock, target };
}

test('recognizes stale legacy locks without changing sessions or the lock', async () => {
  const { state, lock } = await fixture();
  try {
    await mkdir(join(state, 'sessions'));
    await writeFile(join(state, 'sessions', 'keep'), 'session');
    assert.equal(await checkLegacyWorkerLock(state), 'stale');
    await access(lock);
    await access(join(state, 'sessions', 'keep'));
  } finally { await rm(state, { recursive: true, force: true }); }
});

test('rejects fresh and nonempty locks', async () => {
  const { state, lock } = await fixture();
  try {
    const fresh = new Date();
    await utimes(lock, fresh, fresh);
    await assert.rejects(checkLegacyWorkerLock(state), LegacyLockError);
    await writeFile(join(lock, 'owner.json'), '{}');
    await assert.rejects(checkLegacyWorkerLock(state, () => Date.now() + 120_000), LegacyLockError);
    await access(join(lock, 'owner.json'));
  } finally { await rm(state, { recursive: true, force: true }); }
});

test('the worker lock library reclaims a stale lock after preflight', async () => {
  const { state, target } = await fixture();
  try {
    assert.equal(await checkLegacyWorkerLock(state), 'stale');
    const lockfile = createRequire(import.meta.url)('proper-lockfile');
    const release = await lockfile.lock(target, { stale: 30_000, update: 10_000, retries: 0 });
    try { assert.equal(await lockfile.check(target, { stale: 30_000 }), true); }
    finally { await release(); }
    assert.equal(await checkLegacyWorkerLock(state), 'absent');
  } finally { await rm(state, { recursive: true, force: true }); }
});

test('an active lock remains protected by the worker lock library', async () => {
  const { state, lock, target } = await fixture();
  try {
    const fresh = new Date();
    await utimes(lock, fresh, fresh);
    const lockfile = createRequire(import.meta.url)('proper-lockfile');
    await assert.rejects(checkLegacyWorkerLock(state), LegacyLockError);
    await assert.rejects(lockfile.lock(target, { stale: 30_000, update: 10_000, retries: 0 }), { code: 'ELOCKED' });
  } finally { await rm(state, { recursive: true, force: true }); }
});

test('installation accepts an abandoned legacy lock and preserves sessions', async () => {
  const { state, lock } = await fixture();
  const source = join(state, 'source'), root = join(state, 'managed'), config = join(state, 'config.env');
  try {
    await mkdir(join(source, 'windows'), { recursive: true });
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'rivastock-ai-bridge', version: '2.2.1' }));
    for (const file of ['bridge-launcher.mjs', 'update-core.mjs', 'legacy-lock.mjs', 'configure-startup.ps1']) {
      await writeFile(join(source, 'windows', file), 'fixture');
    }
    await writeFile(config, 'AI_BRIDGE_ENDPOINT=https://example.test/functions/v1/ai-bridge\\n'
      + 'AI_BRIDGE_TOKEN=' + 'x'.repeat(64) + '\\nAI_BRIDGE_WORKER_ID=12345678-1234-4234-8234-123456789012\\n');
    await mkdir(join(state, 'sessions'));
    await writeFile(join(state, 'sessions', 'keep'), 'session');
    await installFromDirectory(source, config, root, state, false);
    assert.equal(JSON.parse(await readFile(join(root, 'active.json'), 'utf8')).current, '2.2.1');
    assert.equal(await readFile(join(state, 'sessions', 'keep'), 'utf8'), 'session');
    await access(lock);
  } finally { await rm(state, { recursive: true, force: true }); }
});
