// Determine the actual audio container when providers omit or mislabel Content-Type.
export function audioMime(bytes:Uint8Array):string|null {
  const at=(offset:number,s:string)=>[...s].every((c,i)=>bytes[offset+i]===c.charCodeAt(0));
  if(at(0,'OggS')) return 'audio/ogg';
  if(at(0,'RIFF') && at(8,'WAVE')) return 'audio/wav';
  if(at(0,'#!AMR')) return 'audio/amr';
  if(at(4,'ftyp')) return 'audio/mp4';
  if(bytes[0]===0x1a && bytes[1]===0x45 && bytes[2]===0xdf && bytes[3]===0xa3) return 'audio/webm';
  if(at(0,'ID3')) return 'audio/mpeg';
  if(bytes[0]===0xff && (bytes[1]&0xf6)===0xf0) return 'audio/aac';
  if(bytes[0]===0xff && (bytes[1]&0xe0)===0xe0) return 'audio/mpeg';
  return null;
}

export function imageMime(bytes:Uint8Array):string|null {
  const at=(offset:number,s:string)=>[...s].every((c,i)=>bytes[offset+i]===c.charCodeAt(0));
  if(bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'image/jpeg';
  if(bytes[0]===137 && at(1,'PNG\r\n')) return 'image/png';
  if(at(0,'GIF87a') || at(0,'GIF89a')) return 'image/gif';
  if(at(0,'RIFF') && at(8,'WEBP')) return 'image/webp';
  return null;
}
