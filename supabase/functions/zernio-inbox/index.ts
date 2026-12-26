import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { isChannel, record, readBytesLimited } from '../_shared/omnichannel.ts';
import { providerId, ZernioError, ZernioV2 } from '../_shared/zernio.ts';
import { dispatchOutbox } from '../_shared/omniDispatch.ts';
import { importHistoryPage } from '../_shared/omniHistory.ts';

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
async function attachment(owner: string, messageId: string, index: number, origin: string | null): Promise<Response> {
  if (!db) throw new Error('config');
  const { data: msg, error } = await db.from('omni_messages').select('conversation_id,external_id,attachments')
    .eq('owner_uid',owner).eq('id',messageId).maybeSingle();
  if (error || !msg || !Array.isArray(msg.attachments) || !msg.attachments.some((a: { index: number; type: string }) => a.index === index && a.type === 'image')) {
    return response({ error: 'Imagen inexistente' }, 404, origin);
  }
  const { data: conv, error: ce } = await db.from('omni_conversations').select('external_id,connection_id')
    .eq('owner_uid',owner).eq('id',msg.conversation_id).single();
  if (ce || !conv) throw new Error('db');
  const { data: conn, error: ae } = await db.from('omni_connections').select('account_id')
    .eq('owner_uid',owner).eq('id',conv.connection_id).single();
  if (ae || !conn) throw new Error('db');
  const path = `/conversations/${encodeURIComponent(conv.external_id)}/messages/${encodeURIComponent(msg.external_id)}/attachments/${index}?accountId=${encodeURIComponent(conn.account_id)}`;
  const resolved = await provider.request(path);
  let media: URL;
  try { media = new URL(String(resolved.url)); } catch { throw new Error('media'); }
  const host = media.hostname.toLowerCase();
  const zernio = host === 'api.zernio.com' && media.pathname.startsWith('/v2/');
  const cdn = host.endsWith('.fbcdn.net') || host.endsWith('.cdninstagram.com');
  if (media.protocol !== 'https:' || media.port || media.username || media.password || (!zernio && !cdn)) throw new Error('media host');
  const res = await fetch(media, { redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: zernio ? { Authorization: `Bearer ${key}` } : {} });
  const type = (res.headers.get('content-type') ?? '').split(';')[0].toLowerCase();
  if (!res.ok || !res.body || !['image/jpeg','image/png','image/webp','image/gif'].includes(type)
    || Number(res.headers.get('content-length') ?? 0) > 5_000_000) throw new Error('media');
  const reader = res.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 5_000_000) { await reader.cancel(); throw new Error('media size'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
  const headers = new Headers({ 'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  if (origin && origin === appOrigin()) headers.set('Access-Control-Allow-Origin', origin);
  return new Response(bytes, { headers });
}
async function reconcile(owner: string, id: string, confirmId: unknown): Promise<Record<string, unknown>> {
  if (!db) throw new Error('config');
  const { data: out, error } = await db.from('omni_outbox').select('conversation_id,body,created_at,status')
    .eq('owner_uid',owner).eq('id',id).single();
  if (error || !out || out.status !== 'uncertain') throw new Error('outbox');
  const { data: conv, error: ce } = await db.from('omni_conversations').select('external_id,connection_id')
    .eq('owner_uid',owner).eq('id',out.conversation_id).single();
  if (ce || !conv) throw new Error('conversation');
  const { data: conn, error: ae } = await db.from('omni_connections').select('account_id')
    .eq('owner_uid',owner).eq('id',conv.connection_id).single();
  if (ae || !conn) throw new Error('account');
  const result = await provider.request(`/conversations/${encodeURIComponent(conv.external_id)}/messages?accountId=${encodeURIComponent(conn.account_id)}&limit=100`);
  const rows = Array.isArray(result.data) ? result.data : [];
  const start = Date.parse(out.created_at);
  const matches = rows.map(record).filter((m): m is Record<string,unknown> => {
    if (!m || m.direction !== 'outgoing' || m.message !== out.body || typeof m.id !== 'string') return false;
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

// A conversation.started delivery can arrive before the account is mapped or before
// message.received is delivered. Recover only the newest inbound message for that
// mapped WhatsApp conversation. Never fetch another account's history.
async function recoverWhatsAppStart(owner: string, event: {
  accountId: string; profileId: string | null; conversationId: string | null;
}): Promise<boolean> {
  if (!db || !event.conversationId) return false;
  const { data: connection, error: ce } = await db.from('omni_connections')
    .select('id,profile_id').eq('owner_uid', owner).eq('account_id', event.accountId).eq('channel', 'whatsapp')
    .eq('status', 'connected').maybeSingle();
  if (ce || !connection || (event.profileId && event.profileId !== connection.profile_id)) return false;
  const { data: conversation, error: ve } = await db.from('omni_conversations')
    .select('id').eq('connection_id', connection.id).eq('external_id', event.conversationId).maybeSingle();
  if (ve || !conversation) return false;
  const { count, error: me } = await db.from('omni_messages')
    .select('id', { count: 'exact', head: true }).eq('conversation_id', conversation.id);
  if (me) return false;
  if (count && count > 0) return true;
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
      senderName: typeof m.senderName === 'string' ? m.senderName.slice(0, 160) : null,
      attachments, standby: false, test: false, historical: true,
    } });
    return !error && data !== 'unrouted';
  }
  // The provider may not yet have stored the first message. Its normal
  // message.received webhook will still be processed independently.
  return true;
}

async function recoverEmptyWhatsApp(owner: string): Promise<boolean> {
  if (!db) return false;
  const { data: connections, error: ce } = await db.from('omni_connections')
    .select('id,account_id,profile_id').eq('owner_uid', owner).eq('channel', 'whatsapp').eq('status', 'connected');
  if (ce) return false;
  if (!connections?.length) return true;
  const { data: conversations, error: ve } = await db.from('omni_conversations')
    .select('connection_id,external_id').eq('owner_uid', owner)
    .in('connection_id', connections.map(c => c.id)).order('last_at', { ascending: false }).limit(10);
  if (ve) return false;
  let complete = true;
  for (const conversation of conversations ?? []) {
    const connection = connections.find(c => c.id === conversation.connection_id);
    if (!connection || !providerId(connection.account_id) || !providerId(connection.profile_id)
      || typeof conversation.external_id !== 'string' || !conversation.external_id.length
      || conversation.external_id.length > 200) continue;
    try {
      if (!await recoverWhatsAppStart(owner, { accountId: connection.account_id,
        profileId: connection.profile_id, conversationId: conversation.external_id })) complete = false;
    } catch { complete = false; }
  }
  return complete;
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
  if (!['health','connect','sync','disconnect','dispatch','attachment','reconcile','history'].includes(String(action))) return response({ error: 'Acción inválida' }, 400, origin);
  const { data: owner, error: ownerError } = await userClient.rpc('omni_owner_for', {
    p_action: action === 'dispatch' || action === 'reconcile' ? 'write' : action === 'attachment' ? 'read' : 'admin',
  });
  if (ownerError || !uuid(owner)) return response({ error: 'Sin permiso' }, 403, origin);
  if (!key) return response({ error: 'Falta configurar ZERNIO_API_KEY en Supabase.' }, 503, origin);
  try {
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
    if (action === 'sync') {
      const recovered = await syncProfileWhatsApp(owner);
      const result = await syncAttempts(owner, auth.user.id);
      await syncHealth(owner);
      const whatsappRecoveryComplete = await recoverEmptyWhatsApp(owner);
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
