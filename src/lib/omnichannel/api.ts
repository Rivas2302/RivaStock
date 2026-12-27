import { supabase } from '../supabase';

export type Channel = 'whatsapp' | 'instagram' | 'facebook';
export const channelNames: Record<Channel,string> = { whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Messenger' };
export interface Conversation {
  id: string; contact_name: string; contact_phone?: string | null; channel: Channel; control: 'human' | 'suggest'; assigned_uid: string | null;
  version: number; unread: number; last_at: string; last_message: string | null;
}
export interface Message {
  id: string; direction: 'incoming' | 'outgoing'; body: string | null; status: string; occurred_at: string;
  attachments: Array<{ index: number; type: string }>;
}
export interface Suggestion {
  id: string; version: number; status: string; answer: string | null;
  sources: { documents: Array<{ title: string; section_path: string }>; products: Array<{ name: string; price: number | null; imageUrl?: string | null }> };
}
export interface Connection { id: string; channel: Channel; label: string; status: string }
export interface Outbox { id: string; status: string; body: string; available_at: string; error_code: string | null }

export async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}
export function operate(action: string, conversation: string | null, payload: Record<string, unknown> = {}) {
  return rpc<{ outbox_id?: string; status?: string }>('omni_operator', {
    p_action: action, p_conversation: conversation, p_payload: payload,
  });
}
export async function channelAction<T = { ok: boolean }>(action: string, fields: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke('zernio-inbox', { body: { action, ...fields } });
  if (error) {
    if (error.context instanceof Response) {
      const payload = await error.context.json().catch(() => null) as { error?: string } | null;
      if (payload?.error) throw new Error(payload.error);
    }
    throw new Error('No se pudo conectar con Canales.');
  }
  return data as T;
}
export async function loadImage(messageId: string, index: number): Promise<string> {
  const data = await channelAction<Blob>('attachment', { id: messageId, index });
  if (!(data instanceof Blob) || !data.type.startsWith('image/')) throw new Error('Imagen no disponible.');
  return URL.createObjectURL(data);
}

export function contactLabel(contact: Pick<Conversation, 'contact_name' | 'contact_phone' | 'channel'>): string {
  const name = contact.contact_name?.trim();
  return (name && name.toLowerCase() !== 'contacto' ? name : '') ||
    (contact.channel === 'whatsapp' ? contact.contact_phone : '') || 'Contacto sin nombre';
}
