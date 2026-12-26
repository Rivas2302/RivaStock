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
  const messageId = str(message?.id);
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
    senderName: str(sender?.name,160) ?? str(sender?.username,160), attachments,
    standby: metadata?.standby === true, test: false };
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
    return reply(200);
  } catch { return reply(503); }
});
