// Convert browser-decodable audio to PCM when a source format cannot be played or sought.
export async function playableWav(blob:Blob):Promise<Blob> {
  const ctx=new AudioContext();
  try {
    const audio=await ctx.decodeAudioData(await blob.arrayBuffer());
    const channels=Math.min(audio.numberOfChannels,2), frames=audio.length, rate=audio.sampleRate;
    if (!frames || frames*channels*2 > 160*1024*1024) throw new Error('Audio demasiado largo.');
    const buffer=new ArrayBuffer(44+frames*channels*2), view=new DataView(buffer);
    const str=(offset:number,s:string)=>[...s].forEach((c,i)=>view.setUint8(offset+i,c.charCodeAt(0)));
    str(0,'RIFF'); view.setUint32(4,36+frames*channels*2,true); str(8,'WAVE'); str(12,'fmt ');
    view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,channels,true);
    view.setUint32(24,rate,true); view.setUint32(28,rate*channels*2,true); view.setUint16(32,channels*2,true);
    view.setUint16(34,16,true); str(36,'data'); view.setUint32(40,frames*channels*2,true);
    const data=Array.from({length:channels},(_,i)=>audio.getChannelData(i));
    let offset=44;
    for(let i=0;i<frames;i++) for(let c=0;c<channels;c++) {
      const v=Math.max(-1,Math.min(1,data[c][i]));
      view.setInt16(offset,v<0 ? v*32768 : v*32767,true); offset+=2;
    }
    return new Blob([buffer],{type:'audio/wav'});
  } finally { await ctx.close(); }
}
