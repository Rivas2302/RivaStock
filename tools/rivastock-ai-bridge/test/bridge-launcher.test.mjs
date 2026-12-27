import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { installFromDirectory, sendControl, uninstall, waitForStableWorker } from '../windows/bridge-launcher.mjs';

test('permanent installation preserves configuration and sessions on uninstall', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rivastock-launcher-test-'));
  const source = join(temp, 'source'), root = join(temp, 'install'), state = join(temp, 'state');
  try {
    await mkdir(join(source, 'windows'), { recursive: true });
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'rivastock-ai-bridge', version: '2.2.0' }));
    for (const file of ['bridge-launcher.mjs', 'update-core.mjs', 'configure-startup.ps1']) {
      await writeFile(join(source, 'windows', file), 'fixture');
    }
    const config = join(temp, 'config.env');
    await writeFile(config, 'AI_BRIDGE_ENDPOINT=https://example.test/functions/v1/ai-bridge\n'
      + 'AI_BRIDGE_TOKEN=' + 'x'.repeat(64) + '\nAI_BRIDGE_WORKER_ID=12345678-1234-4234-8234-123456789012\n');
    await installFromDirectory(source, config, root, state, false);
    assert.equal(JSON.parse(await readFile(join(root, 'active.json'), 'utf8')).current, '2.2.0');
    await mkdir(join(state, 'sessions'));
    await writeFile(join(state, 'sessions', 'keep.txt'), 'session');
    await sendControl('profile', 'savings', state);
    assert.equal(JSON.parse(await readFile(join(state, 'control.json'), 'utf8')).value, 'savings');
    await assert.rejects(sendControl('profile', 'unknown', state));
    await assert.rejects(uninstall('no', false, root, state, false));
    await uninstall('--confirm-uninstall', false, root, state, false);
    await access(join(state, 'bridge.env'));
    assert.equal(await readFile(join(state, 'sessions', 'keep.txt'), 'utf8'), 'session');
    await assert.rejects(access(join(root, 'active.json')));
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('candidate must stay alive before activation is confirmed', async () => {
  const worker = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  const result = waitForStableWorker(worker, 1000);
  worker.emit('exit', 75);
  assert.equal(await result, 'offline');
  assert.equal(await waitForStableWorker(worker, 5), 'ready');
});
