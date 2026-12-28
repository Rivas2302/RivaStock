import { readStoredMedia } from './omniMediaStorage.ts';
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { record } from './omnichannel.ts';
import { providerId, ZernioError, ZernioV2 } from './zernio.ts';

export function formatReplyText(body:string, preview:unknown) {
  const p=record(preview);
  const label=typeof p?.body === 'string' && p.body.trim() ? p.body.trim().replace(/\s+/g,' ').slice(0,180) : 'Archivo o mensaje';
  return '↪ En respuesta a: ' + label + '\n\n' + body;
}

// Only public objects in this project's Storage may be shared with the provider.
export function isOwnProductImage(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1500) return false;
  try {
    const image = new URL(value), project = new URL(Deno.env.get('SUPABASE_URL') ?? '');
    return image.protocol === 'https:' && image.origin === project.origin && !image.username && !image.password
      && !image.port && !image.hash && image.pathname.startsWith('/storage/v1/object/public/');
  } catch { return false; }
}

export async function dispatchOutbox(db: SupabaseClient, provider: ZernioV2, owner: string, id: string): Promise<void> {
  const { data: claim, error } = await db.rpc('omni_outbox_claim', { p_owner: owner, p_id: id });
  if (error) throw new Error('db');
  if (!claim) return;
  const item = record(claim);
  if (!item || typeof item.body !== 'string' || typeof item.key !== 'string'
    || typeof item.conversationId !== 'string' || item.conversationId.length > 200 || !providerId(item.accountId)) throw new Error('claim');
  let status = 'uncertain', code: string | null = 'network_or_timeout', message: string | null = null, delay = 0;
  try {
    let sent;
    if (isOwnProductImage(item.productImageUrl)) {
      sent = await provider.sendProductImage(item.conversationId,String(item.accountId),item.body,item.productImageUrl,item.key);
    } else if (typeof item.mediaId === 'string') {
      let media;
      try { media = await readStoredMedia(db,owner,item.mediaId); }
      catch { status = 'failed'; code = 'media_unavailable'; throw new Error('media'); }
      let stickerUrl: string | undefined;
      if (media.row.kind === 'sticker') {
        const {data,error} = await db.storage.from('omni-private-media').createSignedUrl(media.row.storage_path,300);
        if (error || !data) { status = 'failed'; code = 'media_unavailable'; throw new Error('media'); }
        stickerUrl = data.signedUrl;
      }
      sent = await provider.sendAttachment(item.conversationId,String(item.accountId),media.blob,media.row.filename,media.row.voice_note,item.key,stickerUrl);
    } else if (item.isReply === true && item.channel === 'whatsapp' && typeof item.replyTo === 'string' && /^wamid\.[a-zA-Z0-9_.:+/=-]{1,194}$/.test(item.replyTo)) {
      sent = await provider.sendReply(item.conversationId,String(item.accountId),item.body,item.key,item.replyTo);
    } else if (item.isReply === true) {
      sent = await provider.send(item.conversationId,formatReplyText(item.body,item.replyPreview),item.key);
    } else sent = await provider.send(item.conversationId, item.body, item.key);
    message = typeof sent.messageId === 'string' && sent.messageId.length > 0 && sent.messageId.length <= 200 ? sent.messageId : null;
    if (message && (!sent.conversationId || sent.conversationId === item.conversationId)) { status = 'accepted'; code = null; }
    else { message = null; code = 'invalid_response'; }
  } catch (err) {
    if (err instanceof ZernioError) {
      code = err.code;
      if (err.status === 429) { status = 'retry'; delay = err.retryAfter ?? 60; }
      else if (err.status >= 400 && err.status < 500 && ![408,409].includes(err.status)) status = 'failed';
    }
  }
  const { error: finishError } = await db.rpc('omni_outbox_finish', {
    p_owner: owner, p_id: id, p_status: status, p_message: message, p_code: code, p_delay: delay,
  });
  if (finishError) throw new Error('db');
}
