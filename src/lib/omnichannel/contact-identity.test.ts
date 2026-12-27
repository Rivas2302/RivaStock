import { describe, expect, it, vi } from 'vitest';
import { contactIdentity, whatsappPhone } from '../../../supabase/functions/_shared/contact-identity';
import { contactLabel } from './api';

vi.mock('../supabase', () => ({ supabase: {} }));

describe('identidad del contacto', () => {
  it('usa el nombre del participante y su número de WhatsApp', () => {
    expect(contactIdentity('whatsapp', { participantName: ' Ana ', participantId: '5492302555010' }))
      .toEqual({ senderName: 'Ana', contactPhone: '+5492302555010' });
  });
  it('no convierte IDs de otros canales o de conversación en teléfonos', () => {
    expect(contactIdentity('instagram', { id: '5492302555010', participantId: '5492302555010' }).contactPhone).toBeNull();
    expect(whatsappPhone('66c3d2ae7b4f6c8d0e1f2a3b')).toBeNull();
    expect(contactIdentity('whatsapp', { id: '5492302555010' }).contactPhone).toBeNull();
  });
  it('muestra el teléfono cuando falta el nombre', () => {
    expect(contactLabel({ channel: 'whatsapp', contact_name: 'Contacto', contact_phone: '+5492302555010' }))
      .toBe('+5492302555010');
    expect(contactLabel({ channel: 'whatsapp', contact_name: 'Ana', contact_phone: '+5492302555010' })).toBe('Ana');
    expect(contactLabel({ channel: 'whatsapp', contact_name: '' })).toBe('Contacto sin nombre');
  });
  it('acepta datos del remitente entrante como respaldo', () => {
    expect(contactIdentity('whatsapp', {}, { name: 'Luis', phone: '+54 9 2302 555010' }))
      .toEqual({ senderName: 'Luis', contactPhone: '+5492302555010' });
  });
});
