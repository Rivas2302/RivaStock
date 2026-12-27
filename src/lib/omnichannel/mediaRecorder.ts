// Encode mono Opus in Ogg for WhatsApp voice messages.
const encoder = new TextEncoder();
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
  const samples=await monoSamples(blob);
  if (!whatsapp) return new File([wav(samples)],'audio.wav',{type:'audio/wav'});
  const {AudioEncoder,AudioData}=globalThis as unknown as AudioCodecs;
  const config={codec:'opus',sampleRate:48000,numberOfChannels:1,bitrate:32000};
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
