import { audioMime, imageMime } from '../_shared/omniAudio.ts';
import { prepareMedia, readStoredMedia, readyMedia } from '../_shared/omniMediaStorage.ts';
import { MAX_MEDIA_BYTES } from '../_shared/omniMedia.ts';
import { contactIdentity } from '../_shared/contact-identity.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { isChannel, record, readBytesLimited } from '../_shared/omnichannel.ts';
import { providerId, ZernioError, ZernioV2 } from '../_shared/zernio.ts';
import { dispatchOutbox, formatReplyText } from '../_shared/omniDispatch.ts';
import { importHistoryPage } from '../_shared/omniHistory.ts';
import { forwardMessage } from '../_shared/omniForward.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const key = Deno.env.get('ZERNIO_API_KEY') ?? '';
const appUrl = Deno.env.get('ZERNIO_APP_URL') || 'https://rivastock.vercel.app';
const db = url && service ? createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
const provider = new ZernioV2(key);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
function appOrigin(): string | null {
  try {
    const parsed = new URL(appUrl);
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost','127.0.0.1'].includes(parsed.hostname))
      ? parsed.origin : null;
  } catch { return null; }
}
function response(body: unknown, status: number, origin: string | null): Response {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Vary': 'Origin' });
  if (origin && origin === appOrigin()) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}
function safeAuthUrl(value: unknown): string | null {
  try {
    const u = new URL(String(value));
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
function mediaResponse(blob: Blob, mime: string, origin: string | null): Response {
  const headers = new Headers({'Content-Type':'application/octet-stream','X-Omni-Mime':mime,
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'});
  if (origin && origin === appOrigin()) {
    headers.set('Access-Control-Allow-Origin',origin);
    headers.set('Access-Control-Expose-Headers','X-Omni-Mime');
  }
  return new Response(blob,{headers});
}
async function attachment(owner: string, messageId: string, index: number, origin: string | null): Promise<Response> {
  if (!db) throw new Error('config');
  const {data:msg,error} = await db.from('omni_messages').select('conversation_id,external_id,attachments,direction')
    .eq('owner_uid',owner).eq('id',messageId).maybeSingle();
  const att = Array.isArray(msg?.attachments) ? msg.attachments.find((a: {index:number}) => a.index === index) : null;
  if (error || !msg || !att) return response({error:'Adjunto inexistente'},404,origin);
  if (uuid(att.mediaId)) {
    const {blob,row} = await readStoredMedia(db,owner,att.mediaId,msg.conversation_id);
    return mediaResponse(blob,row.mime,origin);
  }
  // A webhook can arrive before the send result. Prefer the private original once it is linked.
  if (msg.direction === 'outgoing' && index === 0) {
    const {data:out} = await db.from('omni_outbox').select('media_id').eq('owner_uid',owner)
      .eq('conversation_id',msg.conversation_id).eq('provider_message_id',msg.external_id).eq('status','accepted').maybeSingle();
    if (uuid(out?.media_id)) {
      const {blob,row}=await readStoredMedia(db,owner,out.media_id,msg.conversation_id);
      return mediaResponse(blob,row.mime,origin);
    }
  }
  if (!['image','audio','video','file','sticker'].includes(att.type)) return response({error:'Adjunto no disponible'},404,origin);
  const {data:conv,error:ce} = await db.from('omni_conversations').select('external_id,connection_id')
    .eq('owner_uid',owner).eq('id',msg.conversation_id).single();
  if (ce || !conv) throw new Error('db');
  const {data:conn,error:ae} = await db.from('omni_connections').select('account_id,channel')
    .eq('owner_uid',owner).eq('id',conv.connection_id).single();
  if (ae || !conn) throw new Error('db');
  let res: Response;
  if (conn.channel === 'whatsapp' && providerId(att.providerMediaId)) {
    res=await fetch('https://zernio.com/api/v1/whatsapp/media/' + encodeURIComponent(att.providerMediaId)
      + '?accountId=' + encodeURIComponent(conn.account_id),{headers:{Authorization:'Bearer ' + key},redirect:'error',signal:AbortSignal.timeout(30000)});
  } else {
    const resolved=await provider.resolveAttachment(conv.external_id,msg.external_id,index,conn.account_id);
    const media=new URL(String(resolved?.url));
    const host=media.hostname.toLowerCase();
    const zernio=host === 'zernio.com' && media.pathname.startsWith('/api/v1/whatsapp/media/');
    const cdn=host.endsWith('.fbcdn.net') || host.endsWith('.cdninstagram.com')
      || (host === 'lookaside.fbsbx.com' && media.pathname.startsWith('/whatsapp_business/attachments/'));
    if (media.protocol !== 'https:' || media.port || media.username || media.password || (!zernio && !cdn)) throw new Error('media host');
    res=await fetch(media,{redirect:'error',signal:AbortSignal.timeout(30000),headers:zernio ? {Authorization:'Bearer ' + key} : {}});
  }
  const mime = (res.headers.get('content-type') ?? '').split(';')[0].toLowerCase();
  const safe = ['image/jpeg','image/png','image/webp','image/gif','audio/mpeg','audio/mp4','audio/ogg',
    'audio/aac','audio/wav','audio/x-wav','audio/webm','audio/amr','video/mp4','video/webm','video/quicktime','video/3gpp'].includes(mime);
  if (!res.ok || !res.body || (!safe && !['file','audio','image','sticker'].includes(att.type)) || Number(res.headers.get('content-length') ?? 0) > MAX_MEDIA_BYTES) throw new Error('media');
  const reader=res.body.getReader(), chunks: Uint8Array[]=[];
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.length;
      if (size > MAX_MEDIA_BYTES) { await reader.cancel(); throw new Error('media size'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(size);
  let offset=0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; }
  if (att.type === 'image' || att.type === 'sticker') {
    const detected=imageMime(bytes);
    if (!detected) throw new Error('image format');
    return mediaResponse(new Blob([bytes]),detected,origin);
  }
  if (att.type === 'audio') {
    const detected=audioMime(bytes);
    if (!detected) throw new Error('audio format');
    return mediaResponse(new Blob([bytes]),detected,origin);
  }
  return mediaResponse(new Blob([bytes]),safe ? mime : 'application/octet-stream',origin);
}
async function reconcile(owner: string, id: string, confirmId: unknown): Promise<Record<string, unknown>> {
  if (!db) throw new Error('config');
  const { data: out, error } = await db.from('omni_outbox').select('conversation_id,body,media_id,created_at,status,reply_to_external_id,reply_to_platform_id,reply_preview')
    .eq('owner_uid',owner).eq('id',id).single();
  if (error || !out || out.status !== 'uncertain') throw new Error('outbox');
  const { data: conv, error: ce } = await db.from('omni_conversations').select('external_id,connection_id')
    .eq('owner_uid',owner).eq('id',out.conversation_id).single();
  if (ce || !conv) throw new Error('conversation');
  const { data: conn, error: ae } = await db.from('omni_connections').select('account_id,channel')
    .eq('owner_uid',owner).eq('id',conv.connection_id).single();
  if (ae || !conn) throw new Error('account');
  const result = await provider.request(`/conversations/${encodeURIComponent(conv.external_id)}/messages?accountId=${encodeURIComponent(conn.account_id)}&limit=100`);
  const rows = Array.isArray(result.data) ? result.data : [];
  const start = Date.parse(out.created_at);
  const {data: media} = out.media_id ? await db.from('omni_media_uploads').select('filename,kind')
    .eq('owner_uid',owner).eq('id',out.media_id).maybeSingle() : {data:null};
  const matches = rows.map(record).filter((m): m is Record<string,unknown> => {
    if (!m || m.direction !== 'outgoing' || typeof m.id !== 'string') return false;
    if (out.media_id) {
      if (!media || !Array.isArray(m.attachments) || !m.attachments.some(a => {
        const v=record(a); return !!v && v.type === media.kind && (v.filename === media.filename || v.name === media.filename);
      })) return false;
    } else {
      const native=conn.channel === 'whatsapp' && typeof out.reply_to_platform_id === 'string'
        && /^wamid\.[a-zA-Z0-9_.:+/=-]{1,194}$/.test(out.reply_to_platform_id);
      const expected=out.reply_to_external_id && !native ? formatReplyText(out.body,out.reply_preview) : out.body;
      if (m.message !== expected) return false;
    }
    const at = Date.parse(String(m.createdAt ?? ''));
    return Number.isFinite(at) && at >= start - 30_000 && at <= start + 300_000;
  });
  if (matches.length !== 1) return { candidate: null };
  const candidate = matches[0];
  if (confirmId !== undefined) {
    if (confirmId !== candidate.id) throw new Error('candidate changed');
    const { data, error: re } = await db.rpc('omni_outbox_reconcile',{p_owner:owner,p_id:id,p_message:candidate.id});
    if (re || data !== true) throw new Error('reconcile');
    return { reconciled: true };
  }
  return { candidate: { id:candidate.id, createdAt:candidate.createdAt, message:candidate.message } };
}

async function ensureProfile(owner: string): Promise<string> {
  if (!db) throw new Error('config');
  const { data: existing, error: readError } = await db.from('omni_profiles').select('profile_id').eq('owner_uid',owner).maybeSingle();
  if (readError) throw new Error('db');
  if (existing) return existing.profile_id;
  let profile: Record<string, unknown>;
  try { profile = await provider.createProfile(owner); }
  catch (error) {
    if (!(error instanceof ZernioError) || error.status !== 409) throw error;
    const found = await provider.request(`/profiles?externalId=${encodeURIComponent(`rivastock:${owner}`)}`);
    const list = Array.isArray(found.data) ? found.data : [found];
    profile = record(list.find(item => record(item)?.externalId === `rivastock:${owner}`)) ?? {};
  }
  const id = providerId(profile.id);
  if (!id || profile.externalId !== `rivastock:${owner}`) throw new Error('profile');
  const { error } = await db.from('omni_profiles').upsert({ owner_uid: owner, profile_id: id }, { onConflict: 'owner_uid', ignoreDuplicates: true });
  if (error) throw new Error('db');
  const { data, error: verify } = await db.from('omni_profiles').select('profile_id').eq('owner_uid',owner).single();
  if (verify || data.profile_id !== id) throw new Error('profile conflict');
  return id;
}

async function syncAttempts(owner: string, actor: string): Promise<{pending:number; failed:number}> {
  if (!db) throw new Error('config');
  const { data: profile, error: pe } = await db.from('omni_profiles').select('profile_id').eq('owner_uid',owner).maybeSingle();
  if (pe) throw new Error('db');
  if (!profile) return {pending:0,failed:0};
  const { data: attempts, error } = await db.from('omni_connection_attempts').select('id,channel')
    .eq('owner_uid',owner).eq('actor_uid',actor).gt('expires_at',new Date().toISOString()).limit(20);
  if (error) throw new Error('db');
  let pending = 0, failed = 0;
  for (const attempt of attempts ?? []) {
    const id = providerId(attempt.id);
    if (!id) continue;
    const connection = await provider.request(`/connections/${id}`);
    if (connection.id !== id || connection.profileId !== profile.profile_id || connection.platform !== attempt.channel) throw new Error('connection mismatch');
    if (connection.status === 'connected' && Array.isArray(connection.accountIds)) {
      for (const raw of connection.accountIds) {
        const accountId = providerId(raw);
        if (!accountId) throw new Error('account');
        const account = await provider.request(`/accounts/${accountId}`);
        if (account.id !== accountId || account.profileId !== profile.profile_id || account.platform !== attempt.channel) throw new Error('account mismatch');
        if (account.status !== 'connected' || account.isActive === false) throw new Error('account not connected');
        const { error: insertError } = await db.from('omni_connections').upsert({
          owner_uid: owner, profile_id: profile.profile_id, account_id: accountId, channel: attempt.channel,
          label: String(account.displayName ?? account.username ?? '').slice(0,160), status: 'connected', updated_at: new Date().toISOString(),
        }, { onConflict: 'account_id', ignoreDuplicates: true });
        if (insertError) throw new Error('db');
        const { data: local, error: localError } = await db.from('omni_connections').select('owner_uid,profile_id,channel')
          .eq('account_id',accountId).single();
        if (localError || local.owner_uid !== owner || local.profile_id !== profile.profile_id || local.channel !== attempt.channel) throw new Error('account conflict');
        await db.from('omni_connections').update({ status: 'connected', updated_at: new Date().toISOString() })
          .eq('account_id',accountId).eq('owner_uid',owner).eq('profile_id',profile.profile_id);
      }
      await db.from('omni_connection_attempts').delete().eq('id',id).eq('owner_uid',owner);
    } else if (connection.status === 'failed' || connection.status === 'expired') {
      failed++;
      await db.from('omni_connection_attempts').delete().eq('id',id).eq('owner_uid',owner);
    } else pending++;
  }
  return {pending,failed};
}

// Recover a WhatsApp account that was connected in Zernio directly to this
// business profile, for example after an interrupted hosted signup.
async function syncProfileWhatsApp(owner: string): Promise<number> {
  if (!db) throw new Error('config');
  const { data: profile, error: pe } = await db.from('omni_profiles').select('profile_id')
    .eq('owner_uid',owner).maybeSingle();
  if (pe) throw new Error('db');
  const profileId = providerId(profile?.profile_id);
  if (!profileId) return 0;
  let cursor: string | null = null, recovered = 0;
  const seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ profileId, platform:'whatsapp', limit:'100' });
    if (cursor) query.set('cursor',cursor);
    const result = await provider.request('/accounts?' + query.toString());
    if (!Array.isArray(result.data)) throw new Error('accounts schema');
    for (const raw of result.data) {
      const account = record(raw), accountId = providerId(account?.id);
      if (!account || !accountId || account.profileId !== profileId || account.platform !== 'whatsapp'
        || account.status !== 'connected' || account.isActive === false) continue;
      const { data: inserted, error: ie } = await db.from('omni_connections').upsert({
        owner_uid:owner, profile_id:profileId, account_id:accountId, channel:'whatsapp',
        label:String(account.displayName ?? account.username ?? '').slice(0,160),
        status:'connected', updated_at:new Date().toISOString(),
      }, {onConflict:'account_id',ignoreDuplicates:true}).select('id');
      if (ie) throw new Error('db');
      const { data: local, error: le } = await db.from('omni_connections')
        .select('owner_uid,profile_id,channel').eq('account_id',accountId).single();
      if (le || !local || local.owner_uid !== owner || local.profile_id !== profileId || local.channel !== 'whatsapp')
        throw new Error('account conflict');
      recovered += inserted?.length ?? 0;
    }
    const next = record(result.pagination)?.nextCursor;
    if (typeof next !== 'string' || !next) return recovered;
    if (next.length > 1500 || seen.has(next)) throw new Error('pagination');
    seen.add(next); cursor = next;
  }
  throw new Error('pagination limit');
}

async function syncHealth(owner: string): Promise<void> {
  if (!db) throw new Error('config');
  const {data: rows,error} = await db.from('omni_connections').select('id,account_id,profile_id,channel,status')
    .eq('owner_uid',owner).neq('status','disconnected');
  if (error) throw new Error('db');
  for (const row of rows ?? []) {
    const id = providerId(row.account_id);
    if (!id) throw new Error('account');
    let status = 'reconnect';
    try {
      const account = await provider.request(`/accounts/${id}`);
      if (account.id === id && account.profileId === row.profile_id && account.platform === row.channel
        && account.status === 'connected' && account.isActive !== false) status = 'connected';
    } catch (error) {
      if (!(error instanceof ZernioError) || error.status !== 404) throw error;
    }
    const {error: updateError} = await db.from('omni_connections').update({status,updated_at:new Date().toISOString()})
      .eq('owner_uid',owner).eq('id',row.id);
    if (updateError) throw new Error('db');
  }
}

// Read-only Zernio requests use a fixed host and server-verified account IDs.
async function zernioInboxPage(path: string): Promise<Record<string, unknown> | null> {
  if (!key || !/^[/]conversations(?:[/][a-zA-Z0-9_:-]+[/]messages)?[?][a-zA-Z0-9_=&%:-]+$/.test(path)) return null;
  const response = await fetch('https://zernio.com/api/v1/inbox' + path, {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024 * 1024) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return record(JSON.parse(new TextDecoder().decode(bytes)));
}

// Refresh display identities for existing WhatsApp conversations on an explicit
// admin sync. Only write to conversations belonging to the verified account.
async function syncWhatsAppContactIdentities(owner: string): Promise<boolean> {
  if (!db) return false;
  const { data: connections, error } = await db.from('omni_connections')
    .select('id,account_id,profile_id').eq('owner_uid', owner).eq('channel', 'whatsapp').eq('status', 'connected');
  if (error) return false;
  for (const connection of connections ?? []) {
    const account = providerId(connection.account_id), profile = providerId(connection.profile_id);
    if (!account || !profile) return false;
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 10; page++) {
      const query = new URLSearchParams({ accountId: account, limit: '100' });
      if (cursor) query.set('cursor', cursor);
      const result = await zernioInboxPage('/conversations?' + query);
      if (!Array.isArray(result?.data)) return false;
      const contacts = [];
      for (const raw of result.data.slice(0, 100)) {
        const conversation = record(raw), id = providerId(conversation?.id);
        if (!conversation || !id || conversation.accountId !== account || conversation.platform !== 'whatsapp'
          || (conversation.profileId && conversation.profileId !== profile)) continue;
        const identity = contactIdentity('whatsapp', conversation);
        if (identity.senderName || identity.contactPhone) contacts.push({ id, ...identity });
      }
      if (contacts.length) {
        const { error: updateError } = await db.rpc('omni_update_contact_identities', {
          p_owner: owner, p_connection: connection.id, p_contacts: contacts,
        });
        if (updateError) return false;
      }
      const next = record(result.pagination)?.nextCursor;
      if (typeof next !== 'string' || !next) { cursor = null; break; }
      if (next.length > 1500 || seen.has(next)) return false;
      seen.add(next); cursor = next;
    }
    if (cursor) return false;
  }
  return true;
}

// On an explicit sync, recover at most the latest message of the sole connected
// WhatsApp account. Skip ambiguous accounts and never import a history window.
async function syncLatestWhatsApp(owner: string): Promise<boolean> {
  if (!db) return false;
  const { data: connections, error } = await db.from('omni_connections')
    .select('account_id,profile_id').eq('owner_uid', owner).eq('channel', 'whatsapp')
    .eq('status', 'connected').limit(2);
  if (error) return false;
  if (!connections?.length) return true;
  if (connections.length !== 1) return false;
  const account = providerId(connections[0].account_id), profile = providerId(connections[0].profile_id);
  if (!account || !profile) return false;
  try {
    const page = await zernioInboxPage('/conversations?' + new URLSearchParams({ accountId: account, limit: '1' }));
    if (!Array.isArray(page?.data)) return false;
    if (!page.data.length) return true;
    const conversation = record(page.data[0]), id = providerId(conversation?.id);
    if (!conversation || !id || conversation.accountId !== account || conversation.platform !== 'whatsapp') return false;
    const messages = await zernioInboxPage('/conversations/' + id + '/messages?' +
      new URLSearchParams({ accountId: account, limit: '1', sortOrder: 'desc' }));
    if (!Array.isArray(messages?.messages)) return false;
    if (!messages.messages.length) return true;
    const m = record(messages.messages[0]);
    if (!m || m.accountId !== account || m.conversationId !== id || m.platform !== 'whatsapp') return false;
    if (m.direction !== 'incoming' || m.isDeleted === true || m.contentNotRetained === true) return true;
    if (typeof m.id !== 'string' || !m.id.length || m.id.length > 200
      || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt))
      || Date.parse(m.createdAt) < Date.now() - 24 * 60 * 60 * 1000) return false;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify([account, id, m.id]))));
    const eventId = 'history_' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
    const attachments = Array.isArray(m.attachments) ? m.attachments.slice(0, 20).map((a, index) => {
      const type = record(a)?.type;
      return { index, type: typeof type === 'string' && ['image','video','file','audio','sticker','share'].includes(type) ? type : 'other' };
    }) : [];
    const { data, error: ingestError } = await db.rpc('omni_ingest', { p_event: {
      id: eventId, type: 'message.received', createdAt: m.createdAt, accountId: account,
      profileId: profile, channel: 'whatsapp', conversationId: id, messageId: m.id,
      direction: 'incoming', text: typeof m.message === 'string' ? m.message.slice(0, 8000) : null,
      senderName: typeof m.senderName === 'string' ? m.senderName.slice(0, 160) : null,
      attachments, standby: false, test: false, historical: true,
    } });
    return !ingestError && data !== 'unrouted';
  } catch { return false; }
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  if (origin && origin !== appOrigin()) return response({ error: 'Origen no permitido' }, 403, null);
  if (req.method === 'OPTIONS') return response(null, 204, origin);
  if (req.method !== 'POST') return response({ error: 'Método inválido' }, 405, origin);
  if (!db || !appOrigin()) return response({ error: 'Servidor de canales sin configurar' }, 503, origin);
  const bearer = req.headers.get('authorization') ?? '';
  if (!bearer.startsWith('Bearer ')) return response({ error: 'Sesión requerida' }, 401, origin);
  const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7));
  const userClient = createClient(url, service, { global: { headers: { Authorization: bearer } }, auth: { persistSession: false, autoRefreshToken: false } });
  if (authError || !auth.user) return response({ error: 'Sesión inválida' }, 401, origin);
  const bytes = await readBytesLimited(req, 16_384);
  if (!bytes) return response({ error: 'Solicitud inválida' }, 413, origin);
  let body: Record<string, unknown> | null;
  try { body = record(JSON.parse(new TextDecoder().decode(bytes))); } catch { body = null; }
  if (!body) return response({ error: 'Solicitud inválida' }, 400, origin);
  const action = body.action;
  if (!['health','connect','sync','disconnect','dispatch','attachment','media-prepare','media-ready','reconcile','history','contacts','forward'].includes(String(action))) return response({ error: 'Acción inválida' }, 400, origin);
  const { data: owner, error: ownerError } = await userClient.rpc('omni_owner_for', {
    p_action: ['dispatch','reconcile','media-prepare','media-ready','forward'].includes(String(action)) ? 'write' : action === 'attachment' ? 'read' : 'admin',
  });
  if (ownerError || !uuid(owner)) return response({ error: 'Sin permiso' }, 403, origin);
  if (!key) return response({ error: 'Falta configurar ZERNIO_API_KEY en Supabase.' }, 503, origin);
  try {
    if (action === 'forward') {
      if (!db || !uuid(body.source) || !uuid(body.destination) || !uuid(body.key)) return response({error:'Solicitud inválida'},400,origin);
      try {
        const ids=await forwardMessage(db,owner,auth.user.id,body.source,body.destination,body.key,
          (index:number)=>attachment(owner,body.source as string,index,null));
        // The scheduled dispatcher continues the group if the first send is delayed.
        if (ids[0]) await dispatchOutbox(db,provider,owner,ids[0]).catch(()=>undefined);
        return response({ok:true,ids},200,origin);
      } catch (e) {
        return response({error:e instanceof Error && e.message === 'format'
          ? 'El adjunto no es compatible con el canal de destino.'
          : 'No se pudo reenviar este mensaje. Revisá el destino y los adjuntos.'},400,origin);
      }
    }
    if (action === 'media-prepare') {
      if (!db || !uuid(body.conversation)) return response({error:'Conversación inválida'},400,origin);
      try { return response(await prepareMedia(db,owner,body.conversation,body),200,origin); }
      catch (e) { return response({error:e instanceof Error && e.message === 'format'
        ? 'Formato o tamaño no admitido por este canal.' : 'No se pudo preparar el adjunto.'},400,origin); }
    }
    if (action === 'media-ready') {
      if (!db || !uuid(body.id) || !uuid(body.conversation)) return response({error:'Adjunto inválido'},400,origin);
      try { return response(await readyMedia(db,owner,body.id,body.conversation),200,origin); }
      catch { return response({error:'El archivo no coincide con su formato o tamaño.'},400,origin); }
    }
    if (action === 'health') {
      await provider.request('/profiles?limit=1');
      return response({ok:true},200,origin);
    }
    if (action === 'reconcile') {
      if (!uuid(body.id) || (body.confirmId !== undefined && (typeof body.confirmId !== 'string' || body.confirmId.length > 200)))
        return response({ error: 'Solicitud inválida' }, 400, origin);
      return response(await reconcile(owner,body.id,body.confirmId),200,origin);
    }
    if (action === 'attachment') {
      if (!uuid(body.id) || !Number.isInteger(body.index) || Number(body.index) < 0 || Number(body.index) > 19)
        return response({ error: 'Imagen inválida' }, 400, origin);
      return await attachment(owner, body.id, Number(body.index), origin);
    }
    if (action === 'connect') {
      if (!isChannel(body.channel)) return response({ error: 'Canal inválido' }, 400, origin);
      const profile = await ensureProfile(owner);
      let reconnectAccountId: string | undefined;
      if (body.reconnectId !== undefined) {
        if (!uuid(body.reconnectId)) return response({ error: 'Cuenta inválida' },400,origin);
        const {data: previous,error: previousError} = await db.from('omni_connections').select('profile_id,channel,status,account_id')
          .eq('owner_uid',owner).eq('id',body.reconnectId).maybeSingle();
        if (previousError || !previous || previous.profile_id !== profile || previous.channel !== body.channel)
          return response({ error: 'Cuenta inválida' },400,origin);
        reconnectAccountId = providerId(previous.account_id) ?? undefined;
      }
      const connection = await provider.startConnection(profile, body.channel, `${appOrigin()}/config?tab=channels`, reconnectAccountId);
      const id = providerId(connection.id), authUrl = safeAuthUrl(connection.authUrl);
      if (!id || !authUrl || connection.profileId !== profile || connection.platform !== body.channel) throw new Error('connection');
      const { error } = await db.from('omni_connection_attempts').insert({ id, owner_uid: owner, actor_uid: auth.user.id, channel: body.channel });
      if (error) throw new Error('db');
      return response({ authUrl }, 200, origin);
    }
    if (action === 'contacts') {
      const complete = await syncWhatsAppContactIdentities(owner);
      return response({ ok: complete }, complete ? 200 : 503, origin);
    }
    if (action === 'sync') {
      const recovered = await syncProfileWhatsApp(owner);
      const result = await syncAttempts(owner, auth.user.id);
      await syncHealth(owner);
      const whatsappRecoveryComplete = await syncLatestWhatsApp(owner);
      return response({ ok: true, ...result, recovered, whatsappRecoveryComplete }, 200, origin);
    }
    if (action === 'history') {
      if (body.confirm !== true || !uuid(body.id)) return response({ error: 'Confirmación requerida' },400,origin);
      const {data: conn,error} = await db.from('omni_connections').select('profile_id,account_id,channel,status')
        .eq('owner_uid',owner).eq('id',body.id).maybeSingle();
      if (error || !conn || conn.status !== 'connected' || !isChannel(conn.channel)
        || !providerId(conn.profile_id) || !providerId(conn.account_id)) throw new Error('account');
      const result = await importHistoryPage(provider,conn.profile_id,conn.account_id,conn.channel,body.cursor,async event => {
        const {error: ingestError} = await db!.rpc('omni_ingest',{p_event:event});
        if (ingestError) throw new Error('history');
      });
      return response(result,200,origin);
    }
    if (action === 'disconnect') {
      if (body.confirm !== true || !uuid(body.id)) return response({ error: 'Confirmación requerida' }, 400, origin);
      const { data: conn, error } = await db.from('omni_connections').select('account_id,profile_id').eq('owner_uid',owner).eq('id',body.id).maybeSingle();
      if (error || !conn) return response({ error: 'Canal inexistente' }, 404, origin);
      const account = providerId(conn.account_id);
      if (!account) throw new Error('account');
      await provider.request(`/accounts/${account}`, 'DELETE', undefined, crypto.randomUUID());
      const { error: updateError } = await db.from('omni_connections').update({ status: 'disconnected', updated_at: new Date().toISOString() })
        .eq('owner_uid',owner).eq('id',body.id);
      if (updateError) throw new Error('db');
      await db.from('omni_audit').insert({ owner_uid: owner, actor_uid: auth.user.id, action: 'disconnect_requested', subject_id: body.id });
      return response({ ok: true, providerDisconnectPending: true }, 200, origin);
    }
    if (!uuid(body.id)) return response({ error: 'Identificador inválido' }, 400, origin);
    await dispatchOutbox(db, provider, owner, body.id);
    return response({ ok: true }, 200, origin);
  } catch (error) {
    const status = error instanceof ZernioError && error.status === 429 ? 429 : 503;
    return response({ error: 'No se pudo completar la operación del canal. Revisá su estado antes de reintentar.' }, status, origin);
  }
});
