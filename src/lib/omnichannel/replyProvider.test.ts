import { describe, expect, it, vi } from 'vitest';
import { ZernioV2 } from '../../../supabase/functions/_shared/zernio.ts';
import { normalizeZernioV2 } from '../../../supabase/functions/_shared/omnichannel.ts';
import { formatReplyText } from '../../../supabase/functions/_shared/omniDispatch.ts';

describe('omnichannel message replies', () => {
  it('sends WhatsApp quotes with the platform message id and idempotency key', async () => {
    const fetcher=vi.fn(async () => new Response(JSON.stringify({success:true,data:{messageId:'wamid.sent'}}),{status:200}));
    const provider=new ZernioV2('test',fetcher as typeof fetch);
    expect(await provider.sendReply('conversation','account','Hola','request','wamid.original')).toEqual({
      messageId:'wamid.sent',conversationId:'conversation',
    });
    const [url,options]=fetcher.mock.calls[0] as unknown as [string,RequestInit];
    expect(url).toContain('/inbox/conversations/conversation/messages');
    expect(JSON.parse(String(options.body))).toMatchObject({accountId:'account',message:'Hola',replyTo:'wamid.original'});
    expect(new Headers(options.headers).get('Idempotency-Key')).toBe('request');
  });
  it('preserves incoming platform and quoted identifiers without keeping raw URLs', () => {
    const result=normalizeZernioV2({apiVersion:2,id:'event',type:'message.received',createdAt:'2026-12-27T12:00:00Z',
      data:{object:{id:'internal',platformMessageId:'wamid.new',accountId:'account',platform:'whatsapp',
        conversationId:'conversation',direction:'incoming',message:'Hola',metadata:{quotedMessageId:'wamid.original'}}}});
    expect(result).toMatchObject({messageId:'internal',platformMessageId:'wamid.new',quotedMessageId:'wamid.original'});
  });
  it('formats a text fallback with a bounded quote', () => {
    expect(formatReplyText('Hola',{body:'  Foto  del pedido  '})).toBe('↪ En respuesta a: Foto del pedido\n\nHola');
    expect(formatReplyText('Hola',null)).toContain('Archivo o mensaje');
  });
});
