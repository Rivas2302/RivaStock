import { createHash, createPublicKey, verify } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export const LAUNCHER_VERSION = '2.0.0';
export const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function compareVersions(left, right) {
  if (!VERSION.test(left) || !VERSION.test(right)) throw new Error('Versión inválida.');
  const a = left.split('.').map(BigInt);
  const b = right.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

// Discovery must work even when installation is not authorized. Explicit checks
// only discover versions; explicit updates can retry a previously failed version.
export function shouldInstallUpdate(settings, manual, manifest, failedVersion, now = Date.now()) {
  if (!manifest || manual === 'check') return false;
  if (manual === 'update') return true;
  return settings.autoUpdate === true && failedVersion !== manifest.version
    && !(Date.parse(settings.deferredUntil ?? '') > now);
}

export function verifyManifest(envelope, publicKey, manifestUrl, installedVersion) {
  if (!envelope || envelope.schema !== 1 || typeof envelope.payload !== 'string'
    || typeof envelope.signature !== 'string' || envelope.payload.length > 32_768) {
    throw new Error('Manifiesto inválido.');
  }
  const bytes = Buffer.from(envelope.payload, 'base64');
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== 'ed25519'
    || !verify(null, bytes, key, Buffer.from(envelope.signature, 'base64'))) {
    throw new Error('Firma de actualización inválida.');
  }
  const data = JSON.parse(bytes.toString('utf8'));
  const origin = new URL(manifestUrl);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('La dirección del manifiesto debe usar HTTPS.');
  }
  if (!data || data.channel !== 'stable' || !VERSION.test(data.version)
    || !VERSION.test(data.minimumLauncherVersion) || !VERSION.test(data.minimumNodeVersion)
    || !Number.isSafeInteger(data.bytes) || data.bytes < 1 || data.bytes > MAX_PACKAGE_BYTES
    || !/^[a-f0-9]{64}$/.test(data.sha256)
    || typeof data.publishedAt !== 'string' || !Number.isFinite(Date.parse(data.publishedAt))
    || typeof data.notes !== 'string' || data.notes.length > 4000) throw new Error('Datos de versión inválidos.');
  if (compareVersions(data.minimumLauncherVersion, LAUNCHER_VERSION) > 0
    || compareVersions(data.minimumNodeVersion, process.versions.node.split('-')[0]) > 0) {
    throw new Error('La actualización requiere un lanzador o Node.js más reciente.');
  }
  const packageUrl = new URL(data.packageUrl, origin);
  if (packageUrl.origin !== origin.origin || packageUrl.username || packageUrl.password
    || packageUrl.search || packageUrl.hash
    || packageUrl.pathname !== '/downloads/rivastock-ai-bridge-' + data.version + '.tgz') {
    throw new Error('Dirección de paquete inválida.');
  }
  if (compareVersions(data.version, installedVersion) <= 0) return null;
  return { ...data, packageUrl: packageUrl.href };
}

export function verifyPackage(bytes, manifest) {
  if (bytes.length !== manifest.bytes
    || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
    throw new Error('El paquete descargado no coincide con el manifiesto firmado.');
  }
}

export async function downloadBounded(url, maxBytes, signal) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.any([
    ...(signal ? [signal] : []), AbortSignal.timeout(120_000),
  ]) });
  if (!response.ok || !response.body) throw new Error('No se pudo descargar la actualización.');
  const length = Number(response.headers.get('content-length'));
  if (length > maxBytes) {
    await response.body.cancel();
    throw new Error('La descarga supera el tamaño permitido.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('La descarga supera el tamaño permitido.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}

function tarString(bytes) {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end < 0 ? bytes.length : end).toString('utf8');
}

function tarOctal(bytes) {
  const value = tarString(bytes).trim();
  if (!/^[0-7]+$/.test(value)) throw new Error('Cabecera tar inválida.');
  const number = Number.parseInt(value, 8);
  if (!Number.isSafeInteger(number)) throw new Error('Tamaño tar inválido.');
  return number;
}

function safeArchivePath(name) {
  if (!name.startsWith('package/') || name.includes('\\') || /[\x00-\x1f<>:"|?*]/.test(name)) return null;
  const parts = name.slice(8).replace(/\/$/, '').split('/');
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..'
    || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return null;
  return parts.join('/');
}

// npm archives contain ordinary files and directories. Reject links, extended
// headers and special entries instead of delegating extraction to a shell.
export async function extractPackage(archive, destination) {
  const tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  const root = resolve(destination);
  const entries = [];
  const seen = new Set();
  let offset = 0;
  let terminated = false;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) { terminated = true; break; }
    const checksum = tarOctal(header.subarray(148, 156));
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
    if (sum !== checksum) throw new Error('Checksum tar inválido.');
    const prefix = tarString(header.subarray(345, 500));
    const base = tarString(header.subarray(0, 100));
    const name = prefix ? prefix + '/' + base : base;
    const type = header[156];
    const size = tarOctal(header.subarray(124, 136));
    const start = offset + 512;
    const end = start + size;
    if (end > tar.length || (type !== 0 && type !== 48 && type !== 53)
      || (type === 53 && size !== 0)) throw new Error('Entrada tar no permitida.');
    if (name !== 'package/' || type !== 53) {
      const rel = safeArchivePath(name);
      if (!rel) throw new Error('Ruta insegura en el paquete.');
      const target = resolve(root, rel);
      const key = rel.toLowerCase();
      if (!target.startsWith(root + sep) || seen.has(key)) throw new Error('Ruta duplicada o insegura.');
      seen.add(key);
      entries.push({ target, type, start, end });
      if (entries.length > 20_000) throw new Error('Demasiados archivos en el paquete.');
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  if (!terminated || !entries.length) throw new Error('Archivo tar incompleto.');
  await mkdir(root, { recursive: false });
  for (const entry of entries) {
    if (entry.type === 53) await mkdir(entry.target, { recursive: true });
    else {
      await mkdir(dirname(entry.target), { recursive: true });
      await writeFile(entry.target, tar.subarray(entry.start, entry.end), { flag: 'wx' });
    }
  }
}
