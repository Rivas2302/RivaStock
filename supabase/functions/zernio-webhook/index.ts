import { dispatchOutbox } from '../_shared/omniDispatch.ts';
import { ZernioV2 } from '../_shared/zernio.ts';
import { contactIdentity } from '../_shared/contact-identity.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { normalizeZernioV2, readBytesLimited, record, verifyStandardWebhook, isChannel } from '../_shared/omnichannel.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const secret = Deno.env.get('ZERNIO_WEBHOOK_SECRET') ?? '';
const db = url && serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null;
const reply = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

// Zernio currently delivers inbox events through its v1 webhook format.
// Verify the raw body before parsing and route only through the stored account mapping.
async function verifyZernioV1(raw: Uint8Array, headers: Headers, signingSecret: string): Promise<boolean> {
  const signature = headers.get('x-zernio-signature') ?? '';
  if (!/^[a-fA-F0-9]{64}$/.test(signature) || !signingSecret) return false;
  const sig = Uint8Array.from(signature.match(/../g) ?? [], part => parseInt(part, 16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(signingSecret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, sig, raw);
}
function normalizeZernioV1(event: Record<string, unknown>) {
  const str = (value: unknown, max = 200) => typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
  const type = str(event.event, 80), id = str(event.id);
  const account = record(event.account), message = record(event.message);
  const conversation = record(event.conversation);
  if (!type || !id || !account) return null;
  const kinds = new Set(['message.received','message.sent','message.edited','message.deleted',
    'message.delivered','message.read','message.failed','conversation.started','conversation.control_changed']);
  if (!kinds.has(type)) return null;
  const accountId = str(account.accountId) ?? str(account.id);
  const channel = message?.platform ?? conversation?.platform ?? account.platform;
  const conversationId = str(message?.conversationId) ?? str(conversation?.id);
  const messageId = (channel === 'whatsapp' ? str(message?.platformMessageId) : null) ?? str(message?.id);
  const createdAt = str(message?.sentAt, 40) ?? str(event.timestamp, 40);
  if (!accountId || !isChannel(channel) || !conversationId || (type.startsWith('message.') && !messageId)
    || !createdAt || !Number.isFinite(Date.parse(createdAt))) return null;
  const direction = message?.direction === 'incoming' || message?.direction === 'outgoing' ? message.direction : null;
  if (type === 'message.received' && direction !== 'incoming') return null;
  const sender = record(message?.sender), metadata = record(event.metadata);
  const attachments = Array.isArray(message?.attachments) ? message.attachments.slice(0, 20).map((item, index) => {
    const t = record(item)?.type;
    return { index, type: typeof t === 'string' && ['image','video','file','audio','sticker','share'].includes(t) ? t : 'other' };
  }) : [];
  return { id, type, createdAt, accountId, profileId: str(account.profileId), channel, conversationId,
    messageId, direction, text: typeof message?.text === 'string' ? message.text.slice(0,8000) : null,
    ...contactIdentity(channel, conversation, direction === 'incoming' ? {
      name: sender?.name ?? message?.senderName, username: sender?.username,
      phone: sender?.phone ?? message?.senderPhone, phoneNumber: sender?.phoneNumber,
    } : null), attachments,
    standby: metadata?.standby === true, test: false };
}

// A conversation.started delivery can arrive before the account is mapped or before
// message.received is delivered. Recover only the newest inbound message for that
// mapped WhatsApp conversation. Never fetch another account's history.
async function recoverWhatsAppStart(event: {
  accountId: string; profileId: string | null; conversationId: string | null;
}): Promise<boolean> {
  if (!db || !event.conversationId) return false;
  const { data: connection, error: ce } = await db.from('omni_connections')
    .select('id,profile_id').eq('account_id', event.accountId).eq('channel', 'whatsapp')
    .eq('status', 'connected').maybeSingle();
  if (ce || !connection || (event.profileId && event.profileId !== connection.profile_id)) return false;
  const { data: conversation, error: ve } = await db.from('omni_conversations')
    .select('id').eq('connection_id', connection.id).eq('external_id', event.conversationId).maybeSingle();
  if (ve || !conversation) return false;
  const { count, error: me } = await db.from('omni_messages')
    .select('id', { count: 'exact', head: true }).eq('conversation_id', conversation.id);
  if (me) return false;
  if (count && count > 0) return true;
  const key = Deno.env.get('ZERNIO_API_KEY');
  if (!key) return false;
  const query = new URLSearchParams({ accountId: event.accountId, limit: '10', sortOrder: 'desc' });
  const response = await fetch('https://zernio.com/api/v1/inbox/conversations/'
    + encodeURIComponent(event.conversationId) + '/messages?' + query, {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(4000),
  });
  if (!response.ok || !response.body) return false;
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 512 * 1024) { await reader.cancel(); return false; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const page = record(JSON.parse(new TextDecoder().decode(bytes)));
  if (!Array.isArray(page?.messages)) return false;
  for (const item of page.messages) {
    const m = record(item);
    if (!m || m.accountId !== event.accountId || m.conversationId !== event.conversationId
      || m.platform !== 'whatsapp' || m.direction !== 'incoming' || m.isDeleted === true
      || typeof m.id !== 'string' || !m.id.length || m.id.length > 200
      || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt))) continue;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify([event.accountId, event.conversationId, m.id]))));
    const id = 'history_' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
    const attachments = Array.isArray(m.attachments) ? m.attachments.slice(0, 20).map((a, index) => {
      const type = record(a)?.type;
      return { index, type: typeof type === 'string' && ['image','video','file','audio','sticker','share'].includes(type) ? type : 'other' };
    }) : [];
    const { data, error } = await db.rpc('omni_ingest', { p_event: {
      id, type: 'message.received', createdAt: m.createdAt, accountId: event.accountId,
      profileId: connection.profile_id, channel: 'whatsapp', conversationId: event.conversationId,
      messageId: m.id, direction: 'incoming', text: typeof m.message === 'string' ? m.message.slice(0, 8000) : null,
      ...contactIdentity('whatsapp', m, { name: m.senderName, phone: m.senderPhone }),
      attachments, standby: false, test: false, historical: true,
    } });
    return !error && data !== 'unrouted';
  }
  // The provider may not yet have stored the first message. Its normal
  // message.received webhook will still be processed independently.
  return true;
}

// A signed inbound event can release a ready stock answer immediately. The outbox
// claim still checks the current version, human control and the channel window.
async function flushInbound(accountId:string, channel:string, profileId:string|null) {
  const key=Deno.env.get('ZERNIO_API_KEY');
  if (!db || !key) return;
  await new Promise(resolve=>setTimeout(resolve,1100));
  const {data:connection,error}=await db.from('omni_connections').select('owner_uid,profile_id')
    .eq('account_id',accountId).eq('channel',channel).eq('status','connected').maybeSingle();
  if (error || !connection || (profileId && connection.profile_id !== profileId)) return;
  const {data:rows,error:queueError}=await db.rpc('omni_auto_prepare',{p_owner:connection.owner_uid});
  if (queueError || !Array.isArray(rows)) return;
  const provider=new ZernioV2(key);
  await Promise.allSettled(rows.filter(r=>typeof r.outbox_id === 'string')
    .map(r=>dispatchOutbox(db!,provider,connection.owner_uid,r.outbox_id)));
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return reply(405);
  if (!db || !secret) return reply(503);
  try {
    const bytes = await readBytesLimited(req, 256 * 1024);
    if (!bytes) return reply(413);
    const v2 = req.headers.has('webhook-signature') || req.headers.has('webhook-id');
    if (v2 ? !await verifyStandardWebhook(bytes, req.headers, secret) : !await verifyZernioV1(bytes, req.headers, secret)) return reply(401);
    let input: unknown;
    try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { return reply(400); }
    const event = record(input);
    if (!event) return reply(400);
    if (v2 ? event.apiVersion !== 2 || event.id !== req.headers.get('webhook-id')
      : typeof event.id !== 'string' || event.id !== req.headers.get('x-zernio-event-id')) return reply(400);
    // Test deliveries never enter the business inbox.
    if (event.test === true || event.type === 'webhook.test' || event.event === 'webhook.test') return reply(200);
    if (v2 && event.type === 'account.disconnected') {
      const obj = record(record(event.data)?.object);
      if (obj && typeof obj.id === 'string' && typeof obj.profileId === 'string' && isChannel(obj.platform)
        && typeof event.createdAt === 'string' && Number.isFinite(Date.parse(event.createdAt))) {
        const { error } = await db.from('omni_connections').update({ status: 'reconnect', updated_at: event.createdAt })
          .eq('account_id', obj.id).eq('profile_id', obj.profileId).eq('channel', obj.platform).lte('updated_at', event.createdAt);
        if (error) return reply(503);
      }
      return reply(200);
    }
    const normalized = v2 ? normalizeZernioV2(event) : normalizeZernioV1(event);
    if (!normalized) return reply(200);
    const { data, error } = await db.rpc('omni_ingest', { p_event: normalized });
    if (error) return reply(503);
    // A newly connected account may be awaiting an authenticated sync. Ask Zernio to retry.
    if (data === 'unrouted') return reply(503);
    if (data === 'recorded' && normalized.type === 'message.received' && normalized.direction === 'incoming' && !normalized.standby) {
      const work=flushInbound(normalized.accountId,normalized.channel,normalized.profileId ?? null).catch(()=>undefined);
      const runtime=(globalThis as unknown as {EdgeRuntime?:{waitUntil:(p:Promise<unknown>)=>void}}).EdgeRuntime;
      if (runtime) runtime.waitUntil(work); else await work;
    }
    if (normalized.type === 'conversation.started' && normalized.channel === 'whatsapp'
      && !await recoverWhatsAppStart(normalized)) return reply(503);
    return reply(200);
  } catch { return reply(503); }
});
