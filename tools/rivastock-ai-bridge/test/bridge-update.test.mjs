import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { compareVersions, downloadBounded, extractPackage, shouldInstallUpdate, verifyManifest, verifyPackage } from '../windows/update-core.mjs';
import { prepareUpdate } from '../windows/bridge-launcher.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const key = publicKey.export({ type: 'spki', format: 'pem' });
const url = 'https://example.com/downloads/rivastock-ai-bridge-manifest.json';
const archive = Buffer.from('archive');
const manifest = {
  version: '2.2.0', publishedAt: '2026-12-26T00:00:00Z', channel: 'stable',
  packageUrl: '/downloads/rivastock-ai-bridge-2.2.0.tgz', bytes: archive.length,
  sha256: createHash('sha256').update(archive).digest('hex'),
  minimumLauncherVersion: '2.0.0', minimumNodeVersion: '20.6.0', notes: 'Prueba',
};
function envelope(data) {
  const payload = Buffer.from(JSON.stringify(data));
  return { schema: 1, payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') };
}

function tar(entries) {
  const chunks = [];
  for (const { name, content = '', type = '0' } of entries) {
    const header = Buffer.alloc(512);
    const body = Buffer.from(content);
    header.write(name, 0, 100);
    header.write(body.length.toString(8).padStart(11, '0') + '\0', 124, 12);
    header.fill(32, 148, 156);
    header.write(type, 156, 1);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    chunks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

test('requires a signed compatible newer version from the same origin', () => {
  assert.equal(compareVersions('2.10.0', '2.9.9'), 1);
  assert.equal(verifyManifest(envelope(manifest), key, url, '2.1.0').version, '2.2.0');
  assert.equal(verifyManifest(envelope(manifest), key, url, '2.2.0'), null);
  assert.equal(verifyManifest(envelope({ ...manifest, version: '2.1.9', packageUrl: '/downloads/rivastock-ai-bridge-2.1.9.tgz' }), key, url, '2.2.0'), null);
  const forged = envelope(manifest);
  forged.payload = Buffer.from(JSON.stringify({ ...manifest, version: '9.0.0' })).toString('base64');
  assert.throws(() => verifyManifest(forged, key, url, '2.1.0'));
  assert.throws(() => verifyManifest(envelope({ ...manifest, packageUrl: 'https://evil.example/file' }), key, url, '2.1.0'));
  assert.throws(() => verifyManifest(envelope({ ...manifest, minimumLauncherVersion: '3.0.0' }), key, url, '2.1.0'));
  assert.throws(() => verifyManifest(envelope(manifest), key, url.replace('https:', 'http:'), '2.1.0'));
  verifyPackage(archive, manifest);
  assert.throws(() => verifyPackage(Buffer.from('changed'), manifest));
});

test('failed npm preparation leaves the previous version untouched and removes its stage', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'RivaStock Bridge update recovery - '));
  const root = join(temp, 'install with spaces');
  const previous = join(root, 'versions', '2.1.0');
  const stage = join(root, 'versions');
  const bytes = tar([
    { name: 'package/package.json', content: JSON.stringify({ name: 'rivastock-ai-bridge', version: '2.2.0' }) },
    { name: 'package/npm-shrinkwrap.json', content: '{ invalid lockfile' },
  ]);
  const original = globalThis.fetch;
  try {
    await mkdir(previous, { recursive: true });
    await writeFile(join(previous, 'still-active.txt'), 'previous version');
    const update = { ...manifest, packageUrl: 'https://example.com/downloads/rivastock-ai-bridge-2.2.0.tgz',
      bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    globalThis.fetch = async () => new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
    await assert.rejects(prepareUpdate(root, join(temp, 'state'), {}, '2.1.0', update));
    assert.equal(await readFile(join(previous, 'still-active.txt'), 'utf8'), 'previous version');
    const remaining = await readdir(stage);
    assert.deepEqual(remaining, ['2.1.0']);
  } finally {
    globalThis.fetch = original;
    await rm(temp, { recursive: true, force: true });
  }
});

test('extracts ordinary files and rejects traversal, links and case collisions', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rivastock-update-test-'));
  try {
    await extractPackage(tar([{ name: 'package/src/file.ts', content: 'ok' }]), join(temp, 'good'));
    assert.equal(await readFile(join(temp, 'good', 'src', 'file.ts'), 'utf8'), 'ok');
    for (const [index, entries] of [
      [{ name: 'package/../escape' }],
      [{ name: 'package/link', type: '2' }],
      [{ name: 'package/CON.txt' }],
      [{ name: 'package/a' }, { name: 'package/A' }],
      [{ name: 'package/file', type: 'x' }],
    ].entries()) {
      await assert.rejects(extractPackage(tar(entries), join(temp, 'bad-' + index)));
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('bounds both declared and streamed download sizes', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('abcd', { headers: { 'content-length': '4' } });
    await assert.rejects(downloadBounded(url, 3));
    globalThis.fetch = async () => new Response('abcd');
    await assert.rejects(downloadBounded(url, 3));
    globalThis.fetch = async () => new Response('abc');
    assert.equal((await downloadBounded(url, 3)).toString(), 'abc');
  } finally { globalThis.fetch = original; }
});

 test('discovery is independent of authorization and manual intent can retry', () => {
  const disabled = { autoUpdate: false };
  assert.equal(shouldInstallUpdate(disabled, null, manifest), false);
  assert.equal(shouldInstallUpdate(disabled, 'check', manifest), false);
  assert.equal(shouldInstallUpdate(disabled, 'update', manifest), true);
  assert.equal(shouldInstallUpdate(disabled, 'update', manifest, manifest.version), true);
  assert.equal(shouldInstallUpdate({ autoUpdate: true }, null, manifest), true);
  assert.equal(shouldInstallUpdate({ autoUpdate: true }, 'check', manifest), false);
  assert.equal(shouldInstallUpdate({ autoUpdate: true }, null, manifest, manifest.version), false);
  assert.equal(shouldInstallUpdate({ autoUpdate: true, deferredUntil: '2030-01-01T00:00:00Z' }, null, manifest, null, Date.parse('2026-12-27')), false);
 });
