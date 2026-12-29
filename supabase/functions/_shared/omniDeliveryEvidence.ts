import { record } from './omnichannel.ts';
import { formatReplyText } from './omniDispatch.ts';

type OutboxEvidence = {
  body: string; created_at: string; media_id: string | null; auto_product_id: string | null;
  reply_to_external_id: string | null; reply_to_platform_id: string | null; reply_preview: unknown;
};
type MediaEvidence = { filename: string; kind: string };

// A single matching outgoing record is required. Missing evidence keeps the send uncertain.
export function deliveryCandidate(rows: unknown[], out: OutboxEvidence, channel: string,
  media: MediaEvidence | null, productUrl: string | null, conversation: string): Record<string, unknown> | null {
  const start = Date.parse(out.created_at);
  if (!Number.isFinite(start)) return null;
  const native = channel === 'whatsapp' && typeof out.reply_to_platform_id === 'string'
    && /^wamid\.[a-zA-Z0-9_.:+/=-]{1,194}$/.test(out.reply_to_platform_id);
  const expected = out.reply_to_external_id && !native ? formatReplyText(out.body, out.reply_preview) : out.body;
  const matches = rows.map(record).filter((m): m is Record<string, unknown> => {
    if (!m || m.direction !== 'outgoing' || typeof m.id !== 'string' || !m.id.length || m.id.length > 200
      || /[\u0000-\u001f\u007f]/.test(m.id) || (m.conversationId != null && m.conversationId !== conversation)) return false;
    const at = Date.parse(String(m.createdAt ?? ''));
    if (!Number.isFinite(at) || at < start - 30_000 || at > start + 300_000) return false;
    if (out.media_id) {
      if (!media || !Array.isArray(m.attachments) || !m.attachments.some(a => {
        const v = record(a);
        return !!v && v.type === media.kind && (v.filename === media.filename || v.name === media.filename);
      })) return false;
      return !out.body || m.message === expected;
    }
    if (m.message !== expected) return false;
    if (out.auto_product_id) {
      if (!productUrl || !Array.isArray(m.attachments)) return false;
      return m.attachments.some(a => {
        const v = record(a);
        return !!v && v.type === 'image' && (v.url === productUrl || v.attachmentUrl === productUrl || v.sourceUrl === productUrl);
      });
    }
    return true;
  });
  return matches.length === 1 ? matches[0] : null;
}
