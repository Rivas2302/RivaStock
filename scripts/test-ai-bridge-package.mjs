import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const packer = join(root, 'scripts', 'package-ai-bridge.mjs');
const packageVersion = JSON.parse(await readFile(join(root, 'tools', 'rivastock-ai-bridge', 'package.json'), 'utf8')).version;

test('release packer signs the package and production refuses unsigned output', async () => {
  const output = await mkdtemp(join(tmpdir(), 'rivastock-bridge-release-test-'));
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const signed = spawnSync(process.execPath, [packer], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        RIVASTOCK_BRIDGE_SIGNING_KEY_BASE64: Buffer.from(privatePem).toString('base64'),
        RIVASTOCK_BRIDGE_OUTPUT_DIR: output,
        VERCEL: '',
        VERCEL_ENV: '',
      },
    });
    assert.equal(signed.status, 0, signed.stderr || signed.stdout);

    const packageName = `rivastock-ai-bridge-${packageVersion}.tgz`;
    const packageBytes = await readFile(join(output, packageName));
    const manifest = JSON.parse(await readFile(join(output, 'rivastock-ai-bridge-manifest.json'), 'utf8'));
    const payload = Buffer.from(manifest.payload, 'base64');
    assert.equal(verify(null, payload, publicKey, Buffer.from(manifest.signature, 'base64')), true);
    const release = JSON.parse(payload.toString('utf8'));
    assert.equal(release.version, packageVersion);
    assert.equal(release.bytes, packageBytes.length);
    assert.equal(release.sha256, createHash('sha256').update(packageBytes).digest('hex'));

    const unsigned = spawnSync(process.execPath, [packer], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, RIVASTOCK_BRIDGE_SIGNING_KEY_FILE: '', RIVASTOCK_BRIDGE_SIGNING_KEY_BASE64: '',
        RIVASTOCK_BRIDGE_OUTPUT_DIR: join(output, 'unsigned'), VERCEL: '1', VERCEL_ENV: 'production' },
    });
    assert.notEqual(unsigned.status, 0);
    assert.match(unsigned.stderr + unsigned.stdout, /requiere RIVASTOCK_BRIDGE_SIGNING_KEY_BASE64/);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
