import { attachmentDescriptor, record, type Channel } from './omnichannel.ts';
import { providerId, ZernioV2 } from './zernio.ts';

type Cursor = { conversations: string | null; messages: string | null };
function cursor(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 1500 ? value : null;
}
function next(page: Record<string, unknown>): string | null {
  return cursor(record(page.pagination)?.nextCursor);
}
async function eventId(account: string, conversation: string, message: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([account,conversation,message]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return `history_${Array.from(hash,b => b.toString(16).padStart(2,'0')).join('')}`;
}

// One bounded page per request. Re-read the profile-scoped conversation page for every cursor.
export async function importHistoryPage(provider: ZernioV2, profile: string, account: string, channel: Channel,
  input: unknown, ingest: (event: Record<string, unknown>) => Promise<void>): Promise<{ next: Cursor | null; imported: number }> {
  const state = record(input);
  const cc = cursor(state?.conversations), mc = cursor(state?.messages);
  const query = new URLSearchParams({profileId:profile,limit:'1'});
  if (cc) query.set('cursor',cc);
  const page = await provider.request(`/conversations?${query}`);
  const raw = Array.isArray(page.data) ? record(page.data[0]) : null;
  const conversation = providerId(raw?.id);
  const after = next(page);
  if (!conversation || raw?.accountId !== account || raw?.platform !== channel) {
    return {next:after ? {conversations:after,messages:null} : null,imported:0};
  }
  const mq = new URLSearchParams({accountId:account,limit:'50'});
  if (mc) mq.set('cursor',mc);
  const messages = await provider.request(`/conversations/${encodeURIComponent(conversation)}/messages?${mq}`);
  if (!Array.isArray(messages.data)) throw new Error('history schema');
  let imported = 0;
  for (const item of messages.data) {
    const m = record(item), id = providerId(m?.id);
    if (!m || !id || (m.accountId && m.accountId !== account) || (m.conversationId && m.conversationId !== conversation)
      || (m.direction !== 'incoming' && m.direction !== 'outgoing') || typeof m.createdAt !== 'string'
      || !Number.isFinite(Date.parse(m.createdAt))) continue;
    await ingest({id:await eventId(account,conversation,id),type:m.direction === 'incoming' ? 'message.received' : 'message.sent',
      createdAt:m.createdAt,accountId:account,profileId:profile,channel,conversationId:conversation,messageId:id,
      direction:m.direction,text:typeof m.message === 'string' ? m.message.slice(0,8000) : null,
      platformMessageId:typeof m.platformMessageId === 'string' ? m.platformMessageId.slice(0,200) : (id.startsWith('wamid.') ? id : null),
      quotedMessageId:typeof record(m.metadata)?.quotedMessageId === 'string' ? String(record(m.metadata)?.quotedMessageId).slice(0,200) : null,
      senderName:typeof raw.participantName === 'string' ? raw.participantName.slice(0,160) : null,
      attachments:Array.isArray(m.attachments) ? m.attachments.slice(0,20).map((v,index)=>attachmentDescriptor(v,index,channel)) : [],standby:false,test:false,historical:true});
    imported++;
  }
  const moreMessages = next(messages);
  return {next:moreMessages ? {conversations:cc,messages:moreMessages} : after ? {conversations:after,messages:null} : null,imported};
}
