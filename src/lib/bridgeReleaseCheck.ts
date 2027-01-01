export type BridgeReleaseCheck = {
  installedVersion: string;
  state: 'current' | 'available';
  version: string;
};

const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function compareBridgeVersions(left: string, right: string): number {
  if (!VERSION.test(left) || !VERSION.test(right)) throw new Error('Versión inválida.');
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function readPublishedFile(path: string, maxBytes: number, signal: AbortSignal): Promise<string> {
  const response = await fetch(path, { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal });
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > maxBytes) throw new Error('Archivo no disponible.');
  const text = await response.text();
  if (text.length > maxBytes) throw new Error('Archivo inválido.');
  return text;
}

/** The web check is informational. The launcher independently verifies the package with its pinned key. */
export async function checkPublishedBridgeRelease(installedVersion: string, signal: AbortSignal): Promise<BridgeReleaseCheck> {
  if (!VERSION.test(installedVersion)) throw new Error('Versión instalada inválida.');
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener('abort', abort, { once: true });
  const timer = globalThis.setTimeout(abort, 15000);
  try {
    const [manifestText, pem] = await Promise.all([
      readPublishedFile('/downloads/rivastock-ai-bridge-manifest.json', 65536, controller.signal),
      readPublishedFile('/downloads/rivastock-ai-bridge-public-key.pem', 4096, controller.signal),
    ]);
    const envelope = JSON.parse(manifestText) as { schema?: number; payload?: string; signature?: string };
    const keyMatch = /^-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----\s*$/.exec(pem.trim());
    if (envelope.schema !== 1 || typeof envelope.payload !== 'string' || envelope.payload.length > 32768
      || typeof envelope.signature !== 'string' || envelope.signature.length > 100 || !keyMatch) {
      throw new Error('Manifiesto inválido.');
    }
    const payload = decodeBase64(envelope.payload);
    const signature = decodeBase64(envelope.signature);
    if (signature.length !== 64) throw new Error('Firma inválida.');
    const key = await crypto.subtle.importKey('spki', decodeBase64(keyMatch[1].replace(/\s/g, '')), 'Ed25519', false, ['verify']);
    if (!await crypto.subtle.verify('Ed25519', key, signature, payload)) throw new Error('Firma inválida.');
    const release = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)) as { channel?: string; version?: string };
    if (release.channel !== 'stable' || typeof release.version !== 'string' || !VERSION.test(release.version)) {
      throw new Error('Versión publicada inválida.');
    }
    return { installedVersion, state: compareBridgeVersions(release.version, installedVersion) > 0 ? 'available' : 'current', version: release.version };
  } finally {
    controller.abort();
    globalThis.clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
