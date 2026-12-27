import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { acquireSupervisorLock, installFromDirectory, sendControl, uninstall, waitForStableWorker } from '../windows/bridge-launcher.mjs';

test('permanent installation preserves configuration and sessions on uninstall', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'RivaStock Bridge launcher test - '));
  const source = join(temp, 'source'), root = join(temp, 'install with spaces'), state = join(temp, 'state data');
  try {
    await mkdir(join(source, 'windows'), { recursive: true });
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'rivastock-ai-bridge', version: '2.2.0' }));
    for (const file of ['bridge-launcher.mjs', 'update-core.mjs', 'legacy-lock.mjs', 'configure-startup.ps1']) {
      await writeFile(join(source, 'windows', file), 'fixture');
    }
    const config = join(temp, 'config.env');
    await writeFile(config, 'AI_BRIDGE_ENDPOINT=https://example.test/functions/v1/ai-bridge\n'
      + 'AI_BRIDGE_TOKEN=' + 'x'.repeat(64) + '\nAI_BRIDGE_WORKER_ID=12345678-1234-4234-8234-123456789012\n');
    await installFromDirectory(source, config, root, state, false);
    assert.equal(JSON.parse(await readFile(join(root, 'active.json'), 'utf8')).current, '2.2.0');
    assert.equal(JSON.parse(await readFile(join(state, 'settings.json'), 'utf8')).autoUpdate, false);
    assert.match((await readFile(join(root, 'launcher', 'uninstall.vbs'), 'utf16le')), /Desinstalar RivaStock AI Bridge/);
    await mkdir(join(root, 'versions', 'foreign-data'), { recursive: true });
    await writeFile(join(root, 'versions', 'foreign-data', 'keep.txt'), 'do not remove');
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
    assert.equal(await readFile(join(root, 'versions', 'foreign-data', 'keep.txt'), 'utf8'), 'do not remove');
    await assert.rejects(uninstall('--confirm-uninstall', false, root, state, false));
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('uninstall with data deletion removes only the owned state tree', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'RivaStock Bridge purge test - '));
  const source = join(temp, 'package'), root = join(temp, 'managed install'), state = join(temp, 'managed state');
  try {
    await mkdir(join(source, 'windows'), { recursive: true });
    await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'rivastock-ai-bridge', version: '2.2.0' }));
    for (const file of ['bridge-launcher.mjs', 'update-core.mjs', 'legacy-lock.mjs', 'configure-startup.ps1']) {
      await writeFile(join(source, 'windows', file), 'fixture');
    }
    const config = join(temp, 'config.env');
    await writeFile(config, 'AI_BRIDGE_ENDPOINT=https://example.test/functions/v1/ai-bridge\n'
      + 'AI_BRIDGE_TOKEN=' + 'x'.repeat(64) + '\nAI_BRIDGE_WORKER_ID=12345678-1234-4234-8234-123456789012\n');
    await installFromDirectory(source, config, root, state, false);
    await assert.rejects(installFromDirectory(source, config, root, state, false));
    await uninstall('--confirm-uninstall', true, root, state, false);
    await assert.rejects(access(state));
    await assert.rejects(access(join(root, 'active.json')));
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('supervisor lock prevents duplicate launches and releases cleanly', async () => {
  const state = await mkdtemp(join(tmpdir(), 'RivaStock Bridge lock test - '));
  try {
    const release = await acquireSupervisorLock(state);
    await assert.rejects(acquireSupervisorLock(state), /ya est\u00e1 iniciado/);
    await release();
    const second = await acquireSupervisorLock(state);
    await second();
  } finally { await rm(state, { recursive: true, force: true }); }
});

test('candidate must stay alive before activation is confirmed', async () => {
  const worker = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  const result = waitForStableWorker(worker, 1000);
  worker.emit('exit', 75);
  assert.equal(await result, 'offline');
  assert.equal(await waitForStableWorker(worker, 5), 'ready');
});
