import { describe, expect, it, vi } from 'vitest';
import { normalizeZernioV2, verifyStandardWebhook, readBytesLimited } from '../../../supabase/functions/_shared/omnichannel';
import { ZernioError, ZernioV2 } from '../../../supabase/functions/_shared/zernio';

const key = new Uint8Array(32).fill(7);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const secret = 'whsec_' + b64(key);
const now = 1_800_000_000;
async function signed(body: string, timestamp = String(now)) {
  const cryptoKey = await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig = await crypto.subtle.sign('HMAC',cryptoKey,new TextEncoder().encode(`evt_1.${timestamp}.${body}`));
  return new Headers({'webhook-id':'evt_1','webhook-timestamp':timestamp,'webhook-signature':'v1,'+b64(new Uint8Array(sig))});
}
const encode = (s: string) => new TextEncoder().encode(s);
const envelope = (overrides: Record<string,unknown> = {}) => ({
  id:'evt_1',type:'message.received',apiVersion:2,createdAt:'2026-12-26T12:00:00Z',
  data:{object:{id:'msg_1',conversationId:'thread_1',accountId:'acc_1',platform:'whatsapp',
    direction:'incoming',message:'Hola',senderName:'Cliente',attachments:[{type:'image',url:'https://untrusted.invalid'}],...overrides}},
});
describe('Zernio v2 contract', () => {
  it('verifies raw bytes, rotation signatures and rejects changes, stale timestamps and v1', async () => {
    const body = JSON.stringify(envelope());
    const headers = await signed(body);
    expect(await verifyStandardWebhook(encode(body),headers,secret,now)).toBe(true);
    expect(await verifyStandardWebhook(encode(body+' '),headers,secret,now)).toBe(false);
    expect(await verifyStandardWebhook(encode(body),headers,secret,now+301)).toBe(false);
    expect(await verifyStandardWebhook(encode(body),headers,'not-a-secret',now)).toBe(false);
    headers.set('webhook-signature','v2,bad '+headers.get('webhook-signature'));
    expect(await verifyStandardWebhook(encode(body),headers,secret,now)).toBe(true);
  });
  it('normalizes only v2 supported channels and discards URLs', () => {
    expect(normalizeZernioV2(envelope())).toMatchObject({channel:'whatsapp',direction:'incoming',attachments:[{index:0,type:'image'}]});
    expect(JSON.stringify(normalizeZernioV2(envelope()))).not.toContain('untrusted');
    expect(normalizeZernioV2({...envelope(),apiVersion:1})).toBeNull();
    expect(normalizeZernioV2(envelope({platform:'marketplace'}))).toBeNull();
    expect(normalizeZernioV2(envelope({metadata:{standby:true}}))?.standby).toBe(true);
  });
  it('limits streamed bodies', async () => {
    expect(await readBytesLimited(new Request('https://test.invalid',{method:'POST',body:'12345'}),4)).toBeNull();
    expect((await readBytesLimited(new Request('https://test.invalid',{method:'POST',body:'1234'}),4))?.length).toBe(4);
  });
  it('uses the v2 host, key and idempotency key without retrying sends', async () => {
    const fetcher = vi.fn(async () => Response.json({messageId:'m1'}));
    const api = new ZernioV2('test-key',fetcher as typeof fetch);
    await api.send('thread','Hola','request-key');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url,init] = fetcher.mock.calls[0] as unknown as [string,RequestInit];
    expect(url).toBe('https://api.zernio.com/v2/messages');
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe('request-key');
    expect(JSON.parse(String(init.body))).toEqual({conversationId:'thread',message:'Hola'});
    const failing = new ZernioV2('test-key', (async () => Response.json({error:{code:'rate_limited'}},{status:429,headers:{'Retry-After':'9'}})) as typeof fetch);
    await expect(failing.send('t','x','k')).rejects.toMatchObject({status:429,code:'rate_limited',retryAfter:9});
    expect(new ZernioError(500,'error')).toBeInstanceOf(Error);
  });
});
