import { contactIdentity } from './contact-identity.ts';

export type Channel = 'whatsapp' | 'instagram' | 'facebook';
export type MessageStatus = 'received' | 'sent' | 'delivered' | 'read' | 'failed' | 'deleted';
export interface Attachment {
  index: number;
  filename?: string;
  providerMediaId?: string;
  type: 'image' | 'video' | 'file' | 'audio' | 'sticker' | 'share' | 'other';
}
export interface NormalizedEvent {
  id: string;
  type: string;
  createdAt: string;
  accountId: string;
  profileId: string | null;
  channel: Channel;
  conversationId: string | null;
  messageId: string | null;
  direction: 'incoming' | 'outgoing' | null;
  text: string | null;
  senderName: string | null;
  contactPhone?: string | null;
  platformMessageId?: string | null;
  quotedMessageId?: string | null;
  attachments: Attachment[];
  standby: boolean;
  test: boolean;
}

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function str(value: unknown, max = 200): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}
export function isChannel(value: unknown): value is Channel {
  return value === 'whatsapp' || value === 'instagram' || value === 'facebook';
}

// Keep only a bounded provider identifier and display name, never a media URL.
export function attachmentDescriptor(item: unknown, index: number, channel: Channel): Attachment {
  const a=record(item), t=a?.type;
  const type = t === 'image' || t === 'video' || t === 'file' || t === 'audio' || t === 'sticker' || t === 'share' ? t : 'other';
  const payload=record(a?.payload);
  let mediaId=typeof payload?.id === 'string' ? payload.id : '';
  if (!mediaId && typeof a?.url === 'string') {
    try {
      const u=new URL(a.url);
      if (u.origin === 'https://zernio.com' && /^\/api\/v1\/whatsapp\/media\/[a-zA-Z0-9_:-]+$/.test(u.pathname))
        mediaId=u.pathname.split('/').pop() ?? '';
    } catch { /* Ignore unrecognized URLs. */ }
  }
  const name=typeof a?.filename === 'string' ? a.filename : typeof a?.name === 'string' ? a.name : '';
  return {index,type,...(name ? {filename:name.replace(/[\\/\u0000-\u001f\u007f]/g,'_').slice(0,180)} : {}),
    ...(channel === 'whatsapp' && /^[a-zA-Z0-9_:-]{1,200}$/.test(mediaId) ? {providerMediaId:mediaId} : {})};
}

// Only the v2 envelope is accepted. URLs and raw provider objects never enter storage.
export function normalizeZernioV2(input: unknown): NormalizedEvent | null {
  const e = record(input);
  const obj = record(record(e?.data)?.object);
  if (!e || e.apiVersion !== 2 || !obj) return null;
  const id = str(e.id), type = str(e.type, 80), createdAt = str(e.createdAt, 40);
  const accountId = str(obj.accountId), channel = obj.platform;
  if (!id || !type || !createdAt || !Number.isFinite(Date.parse(createdAt))
    || !accountId || !isChannel(channel)) return null;
  const kinds = new Set(['message.received', 'message.sent', 'message.edited', 'message.deleted',
    'message.delivered', 'message.read', 'message.failed', 'conversation.control_changed', 'conversation.started']);
  if (!kinds.has(type)) return null;
  const conversationId = str(obj.conversationId);
  const messageId = str(obj.id);
  if (!conversationId || (type.startsWith('message.') && !messageId)) return null;
  const direction = obj.direction === 'incoming' || obj.direction === 'outgoing' ? obj.direction : null;
  const metadata = record(obj.metadata);
  const attachments: Attachment[] = Array.isArray(obj.attachments)
    ? obj.attachments.slice(0,20).map((item,index) => attachmentDescriptor(item,index,channel)) : [];
  const text = typeof obj.message === 'string' ? obj.message.slice(0, 8000) : null;
  return {
    id, type, createdAt, accountId, profileId: str(obj.profileId), channel, conversationId, messageId,
    direction, text, platformMessageId: str(obj.platformMessageId) ?? (messageId?.startsWith('wamid.') ? messageId : null),
    quotedMessageId: str(metadata?.quotedMessageId), ...contactIdentity(channel, obj, direction === 'incoming' ? { name: obj.senderName, phone: obj.senderPhone } : null), attachments,
    standby: metadata?.standby === true, test: e.test === true,
  };
}

function decode64(value: string): Uint8Array | null {
  try {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
    return Uint8Array.from(atob(value), c => c.charCodeAt(0));
  } catch { return null; }
}

export async function verifyStandardWebhook(
  raw: Uint8Array, headers: Headers, secret: string, nowSeconds = Date.now() / 1000,
): Promise<boolean> {
  const id = headers.get('webhook-id') ?? '';
  const timestamp = headers.get('webhook-timestamp') ?? '';
  const signatures = headers.get('webhook-signature') ?? '';
  if (!secret.startsWith('whsec_') || !/^[\w.-]{1,200}$/.test(id) || !/^\d{1,12}$/.test(timestamp)
    || Math.abs(nowSeconds - Number(timestamp)) > 300 || signatures.length > 2048) return false;
  const key = decode64(secret.slice(6));
  if (!key || key.length !== 32) return false;
  const prefix = new TextEncoder().encode(`${id}.${timestamp}.`);
  const bytes = new Uint8Array(prefix.length + raw.length);
  bytes.set(prefix);
  bytes.set(raw, prefix.length);
  const cryptoKey = await crypto.subtle.importKey('raw', new Uint8Array(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const part of signatures.split(/\s+/)) {
    if (!part.startsWith('v1,')) continue;
    const sig = decode64(part.slice(3));
    if (sig?.length === 32 && await crypto.subtle.verify('HMAC', cryptoKey, new Uint8Array(sig), bytes)) return true;
  }
  return false;
}

export async function readBytesLimited(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (!Number.isFinite(declared) || declared < 0 || declared > max || !req.body) return null;
  const reader = req.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
