import { describe, expect, it } from 'vitest';
import { audioMime, imageMime } from '../../../supabase/functions/_shared/omniAudio';
import { webmOpusToOgg } from './mediaRecorder';

describe('audio omnicanal',()=>{
  it('reconoce contenedores aunque el proveedor no informe el MIME',()=>{
    const enc=new TextEncoder();
    expect(audioMime(enc.encode('OggS'))).toBe('audio/ogg');
    expect(audioMime(enc.encode('RIFFxxxxWAVE'))).toBe('audio/wav');
    expect(audioMime(enc.encode('<html>'))).toBeNull();
    expect(imageMime(new Uint8Array([255,216,255,0]))).toBe('image/jpeg');
    expect(imageMime(enc.encode('<html>'))).toBeNull();
    expect(audioMime(new Uint8Array([0xff,0xf1,0,0]))).toBe('audio/aac');
  });
  it('reempaca Opus mono de WebM en Ogg sin depender de AudioEncoder',async()=>{
    const join=(...a:Uint8Array[])=>new Uint8Array(a.flatMap(x=>Array.from(x)));
    const el=(id:number[],data:Uint8Array)=>join(new Uint8Array([...id,0x80|data.length]),data);
    const head=new Uint8Array(19); head.set(new TextEncoder().encode('OpusHead')); head[8]=1;head[9]=1;
    const entry=el([0xae],join(el([0xd7],new Uint8Array([1])),el([0x86],new TextEncoder().encode('A_OPUS')),el([0x63,0xa2],head)));
    const tracks=el([0x16,0x54,0xae,0x6b],entry);
    const cluster=el([0x1f,0x43,0xb6,0x75],el([0xa3],new Uint8Array([0x81,0,0,0x80,0xf8,1])));
    const segment=el([0x18,0x53,0x80,0x67],join(tracks,cluster));
    const ogg=await webmOpusToOgg(new Blob([segment],{type:'audio/webm'}));
    expect(ogg.type).toBe('audio/ogg');
    expect(new TextDecoder().decode((await ogg.arrayBuffer()).slice(0,4))).toBe('OggS');
  });
});
