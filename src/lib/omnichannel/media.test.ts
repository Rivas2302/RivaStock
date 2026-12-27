import { describe, expect, it } from 'vitest';
import { mediaSpec, mediaHeaderMatches, MAX_MEDIA_BYTES } from '../../../supabase/functions/_shared/omniMedia';
import { muxOpus } from './mediaRecorder';
describe('formatos de adjuntos',()=>{
  it('valida formato, tamaño y límites del canal',()=>{
    expect(mediaSpec('foto.jpg','image/jpeg',100,'whatsapp')?.kind).toBe('image');
    expect(mediaSpec('foto.gif','image/gif',100,'whatsapp')).toBeNull();
    expect(mediaSpec('video.mp4','video/mp4',MAX_MEDIA_BYTES,'whatsapp')).toBeNull();
    expect(mediaSpec('doc.pdf','application/pdf',100,'instagram')).toBeNull();
    expect(mediaSpec('voz.ogg','audio/ogg',100,'whatsapp',true)?.voiceNote).toBe(true);
    expect(mediaSpec('voz.wav','audio/wav',100,'whatsapp',true)).toBeNull();
    expect(mediaSpec('foto.jpg','text/html',100,'facebook')).toBeNull();
    expect(mediaSpec('sticker.webp','image/webp',100,'whatsapp',false,true)?.kind).toBe('sticker');
  });
  it('rechaza contenido que no coincide con su cabecera',()=>{
    expect(mediaHeaderMatches('jpg',new Uint8Array([255,216,255]))).toBe(true);
    expect(mediaHeaderMatches('pdf',new TextEncoder().encode('<html>'))).toBe(false);
    expect(mediaHeaderMatches('ogg',new TextEncoder().encode('OggS'))).toBe(true);
  });
  it('genera páginas Ogg con cabeceras Opus y marca final',async()=>{
    const head=new Uint8Array(19); head.set(new TextEncoder().encode('OpusHead')); head[8]=1; head[9]=1;
    const blob=muxOpus([{data:new Uint8Array([1,2]),duration:20000}],960,head);
    const bytes=new Uint8Array(await blob.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0,4))).toBe('OggS');
    const positions=Array.from(bytes.keys()).filter(i=>String.fromCharCode(...bytes.slice(i,i+4))==='OggS');
    expect(positions).toHaveLength(3); expect(bytes[positions[2]+5]).toBe(4);
  });
});

import { attachmentDescriptor } from '../../../supabase/functions/_shared/omnichannel';
it('conserva solo identificadores de medios válidos',()=>{
  expect(attachmentDescriptor({type:'audio',payload:{id:'1234'},url:'https://evil.invalid'},0,'whatsapp')).toEqual({index:0,type:'audio',providerMediaId:'1234'});
  expect(attachmentDescriptor({type:'image',url:'https://evil.invalid/x'},1,'instagram')).toEqual({index:1,type:'image'});
});

it('rechaza formatos de audio incompatibles con WhatsApp',()=>{
  expect(mediaSpec('audio.m4a','audio/mp4',100,'whatsapp')).toBeNull();
});
