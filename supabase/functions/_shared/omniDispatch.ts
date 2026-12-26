import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { record } from './omnichannel.ts';
import { providerId, ZernioError, ZernioV2 } from './zernio.ts';

export async function dispatchOutbox(db: SupabaseClient, provider: ZernioV2, owner: string, id: string): Promise<void> {
  const { data: claim, error } = await db.rpc('omni_outbox_claim', { p_owner: owner, p_id: id });
  if (error) throw new Error('db');
  if (!claim) return;
  const item = record(claim);
  if (!item || typeof item.body !== 'string' || typeof item.key !== 'string'
    || typeof item.conversationId !== 'string' || item.conversationId.length > 200 || !providerId(item.accountId)) throw new Error('claim');
  let status = 'uncertain', code: string | null = 'network_or_timeout', message: string | null = null, delay = 0;
  try {
    const sent = await provider.send(item.conversationId, item.body, item.key);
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
