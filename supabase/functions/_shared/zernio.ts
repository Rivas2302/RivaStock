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
  async resolveAttachment(conversationId:string, messageId:string, index:number, accountId:string) {
    if (!opaqueId(conversationId) || !opaqueId(messageId) || !providerId(accountId) || !Number.isInteger(index) || index < 0 || index > 19)
      throw new Error('Invalid request');
    const url='https://zernio.com/api/v1/inbox/conversations/' + encodeURIComponent(conversationId)
      + '/messages/' + encodeURIComponent(messageId) + '/attachments/' + index + '?format=json&accountId=' + encodeURIComponent(accountId);
    const res=await this.fetcher(url,{headers:{Authorization:'Bearer ' + this.key},redirect:'error',signal:AbortSignal.timeout(15000)});
    if (!res.ok) throw new ZernioError(res.status,'attachment_unavailable');
    return record(await res.json());
  }
  async sendAttachment(conversationId: string, accountId: string, blob: Blob, filename: string, voice: boolean, key: string, stickerUrl?: string) {
    if (!opaqueId(conversationId) || !providerId(accountId) || !this.key) throw new Error('Invalid request');
    if (stickerUrl) {
      const res = await this.fetcher('https://zernio.com/api/v1/inbox/conversations/' + encodeURIComponent(conversationId) + '/messages', {
        method:'POST',headers:{Authorization:'Bearer ' + this.key,'Idempotency-Key':key,'Content-Type':'application/json'},
        body:JSON.stringify({accountId,attachmentUrl:stickerUrl,attachmentType:'sticker'}),
        redirect:'error',signal:AbortSignal.timeout(60000),
      });
      const payload = record(await res.json().catch(() => null)) ?? {};
      if (!res.ok) throw new ZernioError(res.status,'provider_error');
      const data = record(payload.data);
      return {messageId:payload.success === true && typeof data?.messageId === 'string' ? data.messageId : null,conversationId};
    }
    const form = new FormData();
    form.append('accountId',accountId);
    form.append('attachment',blob,filename);
    if (voice) form.append('voiceNote','true');
    const res = await this.fetcher('https://zernio.com/api/v1/inbox/conversations/' + encodeURIComponent(conversationId) + '/messages', {
      method:'POST', headers:{Authorization:'Bearer ' + this.key, 'Idempotency-Key':key, Accept:'application/json'},
      body:form,redirect:'error',signal:AbortSignal.timeout(60000),
    });
    const payload = record(await res.json().catch(() => null)) ?? {};
    if (!res.ok) {
      const retry = Number(res.headers.get('retry-after'));
      throw new ZernioError(res.status,'provider_error',Number.isFinite(retry) && retry > 0 ? Math.min(retry,3600) : null);
    }
    const data = record(payload.data);
    return {messageId:payload.success === true && typeof data?.messageId === 'string' ? data.messageId : null, conversationId};
  }
  async sendProductImage(conversationId:string, accountId:string, message:string, imageUrl:string, key:string) {
    if (!opaqueId(conversationId) || !providerId(accountId) || !this.key) throw new Error('Invalid request');
    const res=await this.fetcher('https://zernio.com/api/v1/inbox/conversations/' + encodeURIComponent(conversationId) + '/messages', {
      method:'POST',headers:{Authorization:'Bearer ' + this.key,'Idempotency-Key':key,'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({accountId,message,attachmentUrl:imageUrl,attachmentType:'image'}),
      redirect:'error',signal:AbortSignal.timeout(60000),
    });
    const payload=record(await res.json().catch(()=>null)) ?? {};
    if (!res.ok) {
      const retry=Number(res.headers.get('retry-after'));
      throw new ZernioError(res.status,'provider_error',Number.isFinite(retry) && retry > 0 ? Math.min(retry,3600) : null);
    }
    const data=record(payload.data);
    return {messageId:payload.success === true && typeof data?.messageId === 'string' ? data.messageId : null,conversationId};
  }
  async sendReply(conversationId:string, accountId:string, message:string, key:string, replyTo:string) {
    if (!opaqueId(conversationId) || !providerId(accountId) || !/^wamid\.[a-zA-Z0-9_.:+/=-]{1,194}$/.test(replyTo)) throw new Error('Invalid request');
    const res = await this.fetcher('https://zernio.com/api/v1/inbox/conversations/' + encodeURIComponent(conversationId) + '/messages', {
      method:'POST',headers:{Authorization:'Bearer ' + this.key,'Idempotency-Key':key,'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({accountId,message,replyTo}),redirect:'error',signal:AbortSignal.timeout(60000),
    });
    const payload=record(await res.json().catch(()=>null)) ?? {};
    if (!res.ok) {
      const retry=Number(res.headers.get('retry-after'));
      throw new ZernioError(res.status,'provider_error',Number.isFinite(retry) && retry > 0 ? Math.min(retry,3600) : null);
    }
    const data=record(payload.data);
    return {messageId:payload.success === true && typeof data?.messageId === 'string' ? data.messageId : null,conversationId};
  }
  send(conversationId: string, message: string, key: string) {
    return this.request('/messages', 'POST', { conversationId, message }, key);
  }
}
export function providerId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-zA-Z0-9_:-]{1,200}$/.test(value) ? value : null;
}

function opaqueId(value:unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:+/=-]{1,200}$/.test(value) && !value.includes('..');
}
