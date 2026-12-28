import { audioMime, imageMime } from './omniAudio.ts';
import { providerId, ZernioV2 } from './zernio.ts';
import { record } from './omnichannel.ts';

const MAX_BYTES=16*1024*1024;
export async function fetchWorkerMedia(reference:unknown,key:string):Promise<Response> {
  const ref=record(reference), attachment=record(ref?.attachment);
  if (!ref || !attachment || !key || typeof ref.conversationId!=='string' || typeof ref.messageId!=='string'
    || !providerId(ref.accountId) || !Number.isInteger(attachment.index) || Number(attachment.index)<0 || Number(attachment.index)>19)
    throw new Error('Invalid media reference');
  const provider=new ZernioV2(key);
  let response:Response;
  if (ref.channel==='whatsapp' && providerId(attachment.providerMediaId)) {
    response=await fetch('https://zernio.com/api/v1/whatsapp/media/'+encodeURIComponent(String(attachment.providerMediaId))
      +'?accountId='+encodeURIComponent(String(ref.accountId)),{
      headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(30000),
    });
  } else {
    const resolved=await provider.resolveAttachment(ref.conversationId,ref.messageId,Number(attachment.index),String(ref.accountId));
    const url=new URL(String(resolved?.url)), host=url.hostname.toLowerCase();
    const zernio=host==='zernio.com' && url.pathname.startsWith('/api/v1/whatsapp/media/');
    const cdn=host.endsWith('.fbcdn.net') || host.endsWith('.cdninstagram.com')
      || (host==='lookaside.fbsbx.com' && url.pathname.startsWith('/whatsapp_business/attachments/'));
    if (url.protocol!=='https:' || url.port || url.username || url.password || (!zernio && !cdn)) throw new Error('Invalid media host');
    response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000),headers:zernio ? {Authorization:'Bearer '+key} : {}});
  }
  if (!response.ok || !response.body || Number(response.headers.get('content-length') ?? 0)>MAX_BYTES) throw new Error('Media unavailable');
  const reader=response.body.getReader(), chunks:Uint8Array[]=[]; let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read(); if (done) break;
      size+=value.length; if (size>MAX_BYTES) { await reader.cancel(); throw new Error('Media too large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(size); let offset=0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; }
  const kind=attachment.type;
  const video=bytes.length>12 && ((bytes[4]===0x66 && bytes[5]===0x74 && bytes[6]===0x79 && bytes[7]===0x70)
    || (bytes[0]===0x1a && bytes[1]===0x45 && bytes[2]===0xdf && bytes[3]===0xa3));
  if (((kind==='image' || kind==='sticker') && !imageMime(bytes)) || (kind==='audio' && !audioMime(bytes)) || (kind==='video' && !video)
    || !['image','sticker','audio','video'].includes(String(kind))) throw new Error('Unsupported media');
  return new Response(bytes,{headers:{'Content-Type':'application/octet-stream','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}
