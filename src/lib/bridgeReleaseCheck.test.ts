import { generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkPublishedBridgeRelease, compareBridgeVersions } from './bridgeReleaseCheck';

function publishedRelease(version: string, tamper = false) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const payload = Buffer.from(JSON.stringify({ channel: 'stable', version }));
  const signature = sign(null, payload, privateKey);
  if (tamper) payload[0] ^= 1;
  const envelope = JSON.stringify({ schema: 1, payload: payload.toString('base64'), signature: signature.toString('base64') });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  vi.stubGlobal('crypto', webcrypto);
  const fetcher = vi.fn(async (url: string) => new Response(url.endsWith('.json') ? envelope : pem));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

afterEach(() => vi.unstubAllGlobals());

describe('published Bridge release', () => {
  it('compares numeric versions and rejects invalid values', () => {
    expect(compareBridgeVersions('2.10.0', '2.9.9')).toBe(1);
    expect(compareBridgeVersions('2.4.35', '2.4.35')).toBe(0);
    expect(() => compareBridgeVersions('latest', '2.4.35')).toThrow();
  });
  it('reports a newer signed version without downloading an installer', async () => {
    const fetcher = publishedRelease('2.4.36');
    await expect(checkPublishedBridgeRelease('2.4.35', new AbortController().signal))
      .resolves.toEqual({ installedVersion: '2.4.35', state: 'available', version: '2.4.36' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('reports current and rejects a modified signature', async () => {
    publishedRelease('2.4.35');
    await expect(checkPublishedBridgeRelease('2.4.35', new AbortController().signal)).resolves.toMatchObject({ state: 'current' });
    publishedRelease('2.4.36', true);
    await expect(checkPublishedBridgeRelease('2.4.35', new AbortController().signal)).rejects.toThrow();
  });
});
