import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { normalizeZernioV2, readBytesLimited, record, verifyStandardWebhook, isChannel } from '../_shared/omnichannel.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const secret = Deno.env.get('ZERNIO_WEBHOOK_SECRET') ?? '';
const db = url && serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null;
const reply = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return reply(405);
  if (!db || !secret) return reply(503);
  try {
    const bytes = await readBytesLimited(req, 256 * 1024);
    if (!bytes) return reply(413);
    if (!await verifyStandardWebhook(bytes, req.headers, secret)) return reply(401);
    let input: unknown;
    try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { return reply(400); }
    const event = record(input);
    if (!event || event.apiVersion !== 2 || event.id !== req.headers.get('webhook-id')) return reply(400);
    // Test deliveries never enter the business inbox.
    if (event.test === true || event.type === 'webhook.test') return reply(200);
    if (event.type === 'account.disconnected') {
      const obj = record(record(event.data)?.object);
      if (obj && typeof obj.id === 'string' && typeof obj.profileId === 'string' && isChannel(obj.platform)
        && typeof event.createdAt === 'string' && Number.isFinite(Date.parse(event.createdAt))) {
        const { error } = await db.from('omni_connections').update({ status: 'reconnect', updated_at: event.createdAt })
          .eq('account_id', obj.id).eq('profile_id', obj.profileId).eq('channel', obj.platform).lte('updated_at', event.createdAt);
        if (error) return reply(503);
      }
      return reply(200);
    }
    const normalized = normalizeZernioV2(event);
    if (!normalized) return reply(200);
    const { data, error } = await db.rpc('omni_ingest', { p_event: normalized });
    if (error) return reply(503);
    // A newly connected account may be awaiting an authenticated sync. Ask Zernio to retry.
    if (data === 'unrouted') return reply(503);
    return reply(200);
  } catch { return reply(503); }
});
