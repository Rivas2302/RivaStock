import type { Channel } from './omnichannel.ts';

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().slice(0, 160);
  return name && name.toLowerCase() !== 'contacto' ? name : null;
}

// Zernio's WhatsApp participantId may contain the international number.
// Never treat conversation IDs, account IDs or other channels' IDs as phones.
export function whatsappPhone(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const digits = value.trim().replace(/[ ()-]/g, '');
  return /^\+?[1-9]\d{7,14}$/.test(digits) ? '+' + digits.replace(/^\+/, '') : null;
}

export function contactIdentity(channel: Channel, conversation: unknown, incomingSender?: unknown) {
  const c = record(conversation), s = record(incomingSender);
  const senderName = cleanName(c?.participantName) ?? cleanName(s?.name) ?? cleanName(s?.username);
  const contactPhone = channel === 'whatsapp'
    ? whatsappPhone(c?.participantPhone) ?? whatsappPhone(c?.phoneNumber)
      ?? whatsappPhone(c?.participantId) ?? whatsappPhone(s?.phoneNumber) ?? whatsappPhone(s?.phone)
    : null;
  return { senderName, contactPhone };
}
