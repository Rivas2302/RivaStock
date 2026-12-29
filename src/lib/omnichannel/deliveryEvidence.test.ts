import { describe, expect, it, vi } from 'vitest';
import { deliveryCandidate } from '../../../supabase/functions/_shared/omniDeliveryEvidence.ts';
import { dispatchOutbox } from '../../../supabase/functions/_shared/omniDispatch.ts';
import { ZernioError } from '../../../supabase/functions/_shared/zernio.ts';

const out = { body: 'Parlante azul', created_at: '2026-12-29T12:00:00Z', media_id: null,
  auto_product_id: null, reply_to_external_id: null, reply_to_platform_id: null, reply_preview: null };
const row = { id: 'msg-1', direction: 'outgoing', createdAt: '2026-12-29T12:00:10Z',
  message: out.body, conversationId: 'chat-1' };

describe('uncertain delivery evidence', () => {
  it('requires a unique matching outgoing message in the same conversation and time window', () => {
    const match = (rows: unknown[]) => deliveryCandidate(rows, out, 'instagram', null, null, 'chat-1');
    expect(match([row])).toEqual(row);
    expect(match([row, { ...row, id: 'msg-2' }])).toBeNull();
    for (const change of [{ direction: 'incoming' }, { conversationId: 'chat-2' }, { message: 'Otro' },
      { createdAt: '2026-12-29T12:10:00Z' }, { id: '' }]) expect(match([{ ...row, ...change }])).toBeNull();
  });
  it('does not reconcile a catalog image from text alone or a different image', () => {
    const product = { ...out, auto_product_id: 'product-1' };
    const url = 'https://project.supabase.co/storage/v1/object/public/products/blue.png';
    const match = (r: unknown, photo: string | null = url) => deliveryCandidate([r], product, 'whatsapp', null, photo, 'chat-1');
    expect(match(row)).toBeNull();
    expect(match({ ...row, attachments: [{ type: 'image', url: 'https://other.test/red.png' }] })).toBeNull();
    const image = { ...row, attachments: [{ type: 'image', url }] };
    expect(match(image)).toEqual(image);
    expect(match(image, null)).toBeNull();
  });
  it('requires matching attachment metadata and caption', () => {
    const media = { filename: 'audio.ogg', kind: 'audio' };
    const attached = { ...row, attachments: [{ type: 'audio', filename: 'audio.ogg' }] };
    const match = (r: unknown) => deliveryCandidate([r], { ...out, media_id: 'file-1' }, 'whatsapp', media, null, 'chat-1');
    expect(match(attached)).toEqual(attached);
    expect(match({ ...attached, message: 'Otra descripción' })).toBeNull();
    expect(match({ ...attached, attachments: [{ type: 'audio', filename: 'other.ogg' }] })).toBeNull();
  });
  it('matches native and quoted replies according to the actual channel', () => {
    const reply = { ...out, reply_to_external_id: 'external', reply_to_platform_id: 'wamid.abc', reply_preview: { body: 'Hola' } };
    expect(deliveryCandidate([row], reply, 'whatsapp', null, null, 'chat-1')).toEqual(row);
    expect(deliveryCandidate([row], reply, 'instagram', null, null, 'chat-1')).toBeNull();
    const quoted = { ...row, message: '↪ En respuesta a: Hola\n\nParlante azul' };
    expect(deliveryCandidate([quoted], reply, 'instagram', null, null, 'chat-1')).toEqual(quoted);
  });
});

describe('outbox dispatch outcome', () => {
  const claim = { body: out.body, key: 'idempotency-key', conversationId: 'chat-1', accountId: 'account-1' };
  async function dispatch(send: () => Promise<unknown>) {
    const rpc = vi.fn().mockResolvedValueOnce({ data: claim, error: null }).mockResolvedValue({ error: null });
    const provider = { send: vi.fn(send) };
    await dispatchOutbox({ rpc } as unknown as Parameters<typeof dispatchOutbox>[0],
      provider as unknown as Parameters<typeof dispatchOutbox>[1], 'owner', 'outbox');
    return { rpc, send: provider.send, finish: rpc.mock.calls[1]?.[1] };
  }
  it.each([
    [new Error('timeout'), 'uncertain', 0], [new ZernioError(409, 'conflict'), 'uncertain', 0],
    [new ZernioError(503, 'unavailable'), 'uncertain', 0], [new ZernioError(429, 'limited', 90), 'retry', 90],
    [new ZernioError(403, 'forbidden'), 'failed', 0],
  ])('classifies %s without issuing a second send', async (error, status, delay) => {
    const { send, finish } = await dispatch(async () => { throw error; });
    expect(send).toHaveBeenCalledTimes(1);
    expect(finish).toMatchObject({ p_status: status, p_delay: delay, p_message: null });
  });
  it('keeps a missing or mismatched acknowledgement uncertain', async () => {
    for (const result of [{}, { messageId: 'm', conversationId: 'other' }]) {
      const { finish } = await dispatch(async () => result);
      expect(finish).toMatchObject({ p_status: 'uncertain', p_code: 'invalid_response', p_message: null });
    }
  });
  it('records a verified acknowledgement and the original idempotency key', async () => {
    const { send, finish } = await dispatch(async () => ({ messageId: 'msg-1', conversationId: 'chat-1' }));
    expect(send).toHaveBeenCalledWith('chat-1', out.body, 'idempotency-key');
    expect(finish).toMatchObject({ p_status: 'accepted', p_message: 'msg-1' });
  });
});
