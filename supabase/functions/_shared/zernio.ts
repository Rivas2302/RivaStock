import { record, type Channel } from './omnichannel.ts';

export class ZernioError extends Error {
  constructor(public status: number, public code: string, public retryAfter: number | null = null) {
    super('Zernio request failed');
  }
}

// The host is fixed. Callers pass paths built from verified server-side IDs.
export class ZernioV2 {
  constructor(private readonly key: string, private readonly fetcher: typeof fetch = fetch) {}
  async request(path: string, method = 'GET', body?: unknown, idempotencyKey?: string): Promise<Record<string, unknown>> {
    if (!this.key || !/^\/[a-zA-Z0-9/_?=&%.:~+-]+$/.test(path) || path.includes('..')) throw new Error('Invalid request');
    const headers = new Headers({ Authorization: `Bearer ${this.key}`, Accept: 'application/json' });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey);
    const response = await this.fetcher(`https://api.zernio.com/v2${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    const payload = record(await response.json().catch(() => null)) ?? {};
    if (!response.ok) {
      const code = record(payload.error)?.code;
      const retry = Number(response.headers.get('retry-after'));
      throw new ZernioError(response.status, typeof code === 'string' ? code.slice(0, 80) : 'provider_error',
        Number.isFinite(retry) && retry > 0 ? Math.min(retry, 3600) : null);
    }
    return payload;
  }
  createProfile(owner: string) {
    return this.request('/profiles', 'POST', { name: `RivaStock ${owner}`, externalId: `rivastock:${owner}` }, owner);
  }
  startConnection(profileId: string, channel: Channel, redirectUrl: string, reconnectAccountId?: string) {
    return this.request('/connections', 'POST', {
      platform: channel, profileId, redirectUrl, ...(reconnectAccountId ? { reconnectAccountId } : {}),
      ...(channel === 'whatsapp' ? { signup: 'hosted', onboarding: 'business_app', language: 'es' }
        : { hostedSelection: true }),
    });
  }
  send(conversationId: string, message: string, key: string) {
    return this.request('/messages', 'POST', { conversationId, message }, key);
  }
}
export function providerId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-zA-Z0-9_:-]{1,200}$/.test(value) ? value : null;
}
