// Encode mono Opus in Ogg for WhatsApp voice messages.
const encoder = new TextEncoder();

// Prefer a high-quality mono stream. Browsers may choose a different bitrate.
export function createVoiceRecorder(stream:MediaStream):MediaRecorder {
  const mime=['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
  try {
    return new MediaRecorder(stream,{...(mime ? {mimeType:mime} : {}),audioBitsPerSecond:128000});
  } catch {
    // Some mobile browsers reject explicit encoding options.
    return new MediaRecorder(stream);
  }
}
function crc32(bytes: Uint8Array) {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 24;
    for (let i=0;i<8;i++) crc = (crc & 0x80000000) ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
}
function page(packet: Uint8Array, seq: number, granule: number, flags: number, serial: number) {
  const segments = Math.floor(packet.length/255)+1;
  if (segments > 255) throw new Error('Paquete de audio demasiado grande.');
  const bytes=new Uint8Array(27+segments+packet.length), view=new DataView(bytes.buffer);
  bytes.set(encoder.encode('OggS')); bytes[5]=flags;
  view.setUint32(6,granule >>> 0,true); view.setUint32(10,Math.floor(granule/4294967296),true);
  view.setUint32(14,serial,true); view.setUint32(18,seq,true); bytes[26]=segments;
  for(let i=0;i<segments-1;i++) bytes[27+i]=255;
  bytes[27+segments-1]=packet.length%255; bytes.set(packet,27+segments);
  view.setUint32(22,crc32(bytes),true);
  return bytes;
}
export function muxOpus(packets: Array<{data:Uint8Array; duration:number}>, samples:number, head:Uint8Array) {
  if (!packets.length || head.length < 19 || head[9] !== 1) throw new Error('Audio Opus inválido.');
  const preSkip=new DataView(head.buffer,head.byteOffset,head.byteLength).getUint16(10,true);
  const vendor=encoder.encode('RivaStock'), tags=new Uint8Array(16+vendor.length), tv=new DataView(tags.buffer);
  tags.set(encoder.encode('OpusTags')); tv.setUint32(8,vendor.length,true); tags.set(vendor,12); tv.setUint32(12+vendor.length,0,true);
  const serial=crypto.getRandomValues(new Uint32Array(1))[0];
  const pages: Uint8Array[]=[page(head,0,0,2,serial),page(tags,1,0,0,serial)];
  let granule=0;
  packets.forEach((p,i) => {
    granule += Math.round(p.duration * 48000 / 1000000);
    const last=i===packets.length-1;
    pages.push(page(p.data,i+2,last ? Math.min(granule,samples+preSkip) : granule,last ? 4 : 0,serial));
  });
  return new Blob(pages.map(p => p.slice().buffer as ArrayBuffer),{type:'audio/ogg'});
}
type Element = {id:number; start:number; end:number; unknown:boolean};
function vint(bytes:Uint8Array,at:number,identifier=false) {
  const first=bytes[at]; if (!first) throw new Error('WebM inválido.');
  let length=1, mask=0x80;
  while (!(first & mask) && length<8) {length++;mask>>=1;}
  if (at+length>bytes.length || (identifier && length>4)) throw new Error('WebM inválido.');
  let value=identifier ? first : first & (mask-1);
  let unknown=!identifier && (first & (mask-1)) === mask-1;
  for(let i=1;i<length;i++) {value=value*256+bytes[at+i];unknown=unknown && bytes[at+i] === 255;}
  return {length,value,unknown};
}
function element(bytes:Uint8Array,at:number,limit:number):Element {
  const id=vint(bytes,at,true), size=vint(bytes,at+id.length);
  const start=at+id.length+size.length, end=size.unknown ? limit : start+size.value;
  if (start>limit || end>limit || end<start) throw new Error('WebM inválido.');
  return {id:id.value,start,end,unknown:size.unknown};
}
function opusDuration(packet:Uint8Array) {
  if (!packet.length) throw new Error('Paquete Opus inválido.');
  const config=packet[0]>>3, code=packet[0]&3;
  const frame=config>=16 ? 120<<(config&3) : config>=12 ? 480<<(config&1)
    : (config&3)===3 ? 2880 : 480<<(config&3);
  const count=code===0 ? 1 : code===3 ? (packet[1] ?? 0)&63 : 2;
  const samples=frame*count;
  if (!count || samples>5760) throw new Error('Paquete Opus inválido.');
  return samples;
}
// MediaRecorder commonly produces WebM/Opus. Repackage the original packets as Ogg.
export async function webmOpusToOgg(blob:Blob):Promise<Blob> {
  const bytes=new Uint8Array(await blob.arrayBuffer());
  let segment:Element|undefined;
  for(let pos=0;pos<bytes.length;) {
    const e=element(bytes,pos,bytes.length);
    if(e.id===0x18538067) {segment=e;break;}
    if(e.end<=pos) throw new Error('WebM inválido.');
    pos=e.end;
  }
  if(!segment) throw new Error('WebM inválido.');
  let track=0, head:Uint8Array|undefined;
  const packets:Array<{data:Uint8Array;duration:number}>=[];
  const top=new Set([0x114d9b74,0x1549a966,0x1654ae6b,0x1f43b675,0x1c53bb6b,0x1254c367,0x1941a469,0x1043a770]);
  function block(e:Element) {
    const t=vint(bytes,e.start), p=e.start+t.length;
    if(t.value!==track || p+3>e.end) return;
    if(bytes[p+2]&6) throw new Error('Audio con lacing no compatible.');
    const data=bytes.slice(p+3,e.end), samples=opusDuration(data);
    packets.push({data,duration:samples*1000000/48000});
  }
  for(let pos=segment.start;pos<segment.end;) {
    const e=element(bytes,pos,segment.end);
    if(e.id===0x1654ae6b) {
      for(let p=e.start;p<e.end;) {
        const entry=element(bytes,p,e.end); p=entry.end;
        if(entry.id!==0xae) continue;
        let number=0, codec='', priv:Uint8Array|undefined;
        for(let q=entry.start;q<entry.end;) {
          const v=element(bytes,q,entry.end); q=v.end;
          if(v.id===0xd7) {number=0;for(const b of bytes.slice(v.start,v.end)) number=number*256+b;}
          if(v.id===0x86) codec=new TextDecoder().decode(bytes.slice(v.start,v.end));
          if(v.id===0x63a2) priv=bytes.slice(v.start,v.end);
        }
        if(codec==='A_OPUS' && priv && priv.length>=19 && priv[9]===1) {track=number;head=priv;}
      }
    }
    if(e.id===0x1f43b675) {
      let q=e.start;
      while(q<e.end) {
        const v=element(bytes,q,e.end);
        if(e.unknown && top.has(v.id)) break;
        if(v.id===0xa3 && track) block(v);
        if(v.id===0xa0 && track) {
          for(let r=v.start;r<v.end;) {const sub=element(bytes,r,v.end);r=sub.end;if(sub.id===0xa1) block(sub);}
        }
        if(v.end<=q) throw new Error('WebM inválido.');
        q=v.end;
      }
      pos=q;
    } else pos=e.end;
  }
  if(!head || !packets.length) throw new Error('No se encontró audio Opus mono.');
  const total=packets.reduce((n,p)=>n+Math.round(p.duration*48000/1000000),0);
  const skip=new DataView(head.buffer,head.byteOffset,head.byteLength).getUint16(10,true);
  return muxOpus(packets,Math.max(0,total-skip),head);
}
type Encoded = {byteLength:number; duration:number|null; copyTo:(dest:Uint8Array)=>void};
type AudioEncoderInstance = {configure:(c:object)=>void; encode:(d:{close:()=>void})=>void; flush:()=>Promise<void>; close:()=>void};
type AudioCodecs = {
  AudioEncoder?: {new(init:{output:(c:Encoded,m:{decoderConfig?:{description?:ArrayBuffer|ArrayBufferView}})=>void;error:(e:Error)=>void}):AudioEncoderInstance;
    isConfigSupported:(c:object)=>Promise<{supported:boolean}>};
  AudioData?: new(init:{format:string;sampleRate:number;numberOfFrames:number;numberOfChannels:number;timestamp:number;data:Float32Array})=>{close:()=>void};
};
async function monoSamples(blob: Blob) {
  const ctx=new AudioContext();
  try {
    const decoded=await ctx.decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > 125) throw new Error('El audio supera los 2 minutos.');
    const n=Math.ceil(decoded.duration*48000);
    const offline=new OfflineAudioContext(1,n,48000), source=offline.createBufferSource();
    source.buffer=decoded; source.connect(offline.destination); source.start();
    return (await offline.startRendering()).getChannelData(0).slice();
  } finally { await ctx.close(); }
}
function wav(samples:Float32Array) {
  const bytes=new ArrayBuffer(44+samples.length*2), v=new DataView(bytes);
  const str=(offset:number,s:string) => [...s].forEach((c,i)=>v.setUint8(offset+i,c.charCodeAt(0)));
  str(0,'RIFF'); v.setUint32(4,36+samples.length*2,true); str(8,'WAVE'); str(12,'fmt ');
  v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true); v.setUint32(24,48000,true);
  v.setUint32(28,96000,true); v.setUint16(32,2,true); v.setUint16(34,16,true); str(36,'data'); v.setUint32(40,samples.length*2,true);
  samples.forEach((s,i)=>{ const n=Math.max(-1,Math.min(1,s)); v.setInt16(44+i*2,n<0?n*32768:n*32767,true); });
  return new Blob([bytes],{type:'audio/wav'});
}
export async function recordingFile(blob:Blob, whatsapp:boolean):Promise<File> {
  if (!blob.size) throw new Error('La grabación quedó vacía. Volvé a intentar con el micrófono activo.');
  if (whatsapp && blob.type.startsWith('audio/ogg')) {
    const head=new Uint8Array(await blob.slice(0,64).arrayBuffer());
    const at=new TextDecoder('latin1').decode(head).indexOf('OpusHead');
    if (at>=0 && head[at+9]===1) return new File([blob],'nota-de-voz.ogg',{type:'audio/ogg'});
  }
  if (whatsapp && blob.type.startsWith('audio/webm')) {
    try {return new File([await webmOpusToOgg(blob)],'nota-de-voz.ogg',{type:'audio/ogg'});}
    catch { /* Fall back to PCM and the browser's Opus encoder. */ }
  }
  const samples=await monoSamples(blob);
  if (!whatsapp) return new File([wav(samples)],'audio.wav',{type:'audio/wav'});
  const {AudioEncoder,AudioData}=globalThis as unknown as AudioCodecs;
  const config={codec:'opus',sampleRate:48000,numberOfChannels:1,bitrate:96000};
  if (!AudioEncoder || !AudioData || !(await AudioEncoder.isConfigSupported(config)).supported)
    throw new Error('Este navegador no permite grabar notas de voz para WhatsApp. Adjuntá un audio Ogg Opus.');
  const packets:Array<{data:Uint8Array;duration:number}>=[]; let head:Uint8Array|undefined, failure:Error|undefined;
  const enc=new AudioEncoder({output:(chunk,meta)=>{
    const data=new Uint8Array(chunk.byteLength); chunk.copyTo(data); packets.push({data,duration:chunk.duration ?? 20000});
    const desc=meta.decoderConfig?.description;
    if (desc) head=desc instanceof ArrayBuffer ? new Uint8Array(desc).slice() : new Uint8Array(desc.buffer,desc.byteOffset,desc.byteLength).slice();
  },error:e=>{failure=e;}});
  try {
    enc.configure(config);
    // Pad the final frame and encoder delay before flushing.
    for(let i=0;i<samples.length+960;i+=960) {
      const frame=new Float32Array(960); frame.set(samples.subarray(i,Math.min(i+960,samples.length)));
      const data=new AudioData({format:'f32-planar',sampleRate:48000,numberOfFrames:960,numberOfChannels:1,timestamp:Math.round(i*1000000/48000),data:frame});
      enc.encode(data); data.close();
    }
    await enc.flush();
    if (failure) throw failure;
    if (!head) throw new Error('No se pudo codificar la nota de voz.');
    return new File([muxOpus(packets,samples.length,head)],'nota-de-voz.ogg',{type:'audio/ogg'});
  } finally { enc.close(); }
}
