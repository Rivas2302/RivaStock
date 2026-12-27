import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workerDirectory = join(repositoryRoot, 'tools', 'rivastock-ai-bridge');
const outputDirectory = process.env.RIVASTOCK_BRIDGE_OUTPUT_DIR
  ? resolve(process.env.RIVASTOCK_BRIDGE_OUTPUT_DIR)
  : join(repositoryRoot, 'public', 'downloads');
const pkg = JSON.parse(await readFile(join(workerDirectory, 'package.json'), 'utf8'));
const stage = await mkdtemp(join(tmpdir(), 'rivastock-bridge-pack-'));

try {
  await mkdir(outputDirectory, { recursive: true });
  for (const name of ['package.json', 'npm-shrinkwrap.json', '.env.example', 'README.md', 'tsconfig.json', 'src', 'windows']) {
    await cp(join(workerDirectory, name), join(stage, name), { recursive: true });
  }
  let signingKey;
  const signingKeyFile = process.env.RIVASTOCK_BRIDGE_SIGNING_KEY_FILE;
  const signingKeyBase64 = process.env.RIVASTOCK_BRIDGE_SIGNING_KEY_BASE64;
  if (signingKeyFile && signingKeyBase64) {
    throw new Error('Configure una sola fuente para la clave privada Ed25519.');
  }
  if (signingKeyFile || signingKeyBase64) {
    const keyBytes = signingKeyFile
      ? await readFile(signingKeyFile)
      : Buffer.from(signingKeyBase64, 'base64');
    signingKey = createPrivateKey(keyBytes);
    if (signingKey.asymmetricKeyType !== 'ed25519') throw new Error('Se requiere una clave Ed25519.');
    const publicKey = createPublicKey(signingKey);
    await writeFile(join(stage, 'windows', 'trusted-update-key.pem'),
      publicKey.export({ type: 'spki', format: 'pem' }));
  } else {
    if (process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production') {
      throw new Error('La publicación de producción requiere RIVASTOCK_BRIDGE_SIGNING_KEY_BASE64.');
    }
    // Development packages cannot enable automatic updates.
    await rm(join(stage, 'windows', 'trusted-update-key.pem'), { force: true });
  }
  const npm = process.env.npm_execpath
    || join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const result = spawnSync(process.execPath, [npm, 'pack', '--ignore-scripts', '--pack-destination', outputDirectory], {
    cwd: stage, stdio: 'inherit', shell: false, windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('No se pudo empaquetar el Bridge.');
  const versioned = join(outputDirectory, pkg.name + '-' + pkg.version + '.tgz');
  await copyFile(versioned, join(outputDirectory, 'rivastock-ai-bridge-latest.tgz'));
  const manifestPath = join(outputDirectory, 'rivastock-ai-bridge-manifest.json');
  const publicKeyPath = join(outputDirectory, 'rivastock-ai-bridge-public-key.pem');
  if (signingKey) {
    const bytes = await readFile(versioned);
    const payload = Buffer.from(JSON.stringify({
      version: pkg.version, publishedAt: new Date().toISOString(), channel: 'stable',
      packageUrl: '/downloads/' + pkg.name + '-' + pkg.version + '.tgz',
      bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      minimumLauncherVersion: '2.0.0', minimumNodeVersion: '20.6.0',
      notes: 'Actualización del AI Bridge ' + pkg.version,
    }));
    const signature = sign(null, payload, signingKey);
    if (!verify(null, payload, createPublicKey(signingKey), signature)) throw new Error('Firma inválida.');
    await writeFile(manifestPath, JSON.stringify({ schema: 1,
      payload: payload.toString('base64'), signature: signature.toString('base64') }));
    await writeFile(publicKeyPath, createPublicKey(signingKey).export({ type: 'spki', format: 'pem' }));
  } else {
    await rm(manifestPath, { force: true });
    await rm(publicKeyPath, { force: true });
    process.stdout.write('Paquete de desarrollo sin actualizaciones automáticas firmadas.\n');
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}
