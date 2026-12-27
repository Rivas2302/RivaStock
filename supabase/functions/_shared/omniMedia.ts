import type { Channel } from './omnichannel.ts';

export type MediaKind = 'image' | 'audio' | 'video' | 'file' | 'sticker';
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
type Spec = { kind: Exclude<MediaKind,'sticker'>; mime: string; aliases?: string[] };
const formats: Record<string,Spec> = {
  jpg:{kind:'image',mime:'image/jpeg',aliases:['image/jpg']}, jpeg:{kind:'image',mime:'image/jpeg',aliases:['image/jpg']},
  png:{kind:'image',mime:'image/png'}, webp:{kind:'image',mime:'image/webp'}, gif:{kind:'image',mime:'image/gif'},
  mp4:{kind:'video',mime:'video/mp4'}, mov:{kind:'video',mime:'video/quicktime'}, webm:{kind:'video',mime:'video/webm',aliases:['audio/webm']},
  '3gp':{kind:'video',mime:'video/3gpp'},
  mp3:{kind:'audio',mime:'audio/mpeg',aliases:['audio/mp3']}, ogg:{kind:'audio',mime:'audio/ogg',aliases:['application/ogg','audio/opus']},
  m4a:{kind:'audio',mime:'audio/mp4',aliases:['audio/x-m4a']}, aac:{kind:'audio',mime:'audio/aac'},
  wav:{kind:'audio',mime:'audio/wav',aliases:['audio/x-wav','audio/wave']}, amr:{kind:'audio',mime:'audio/amr'},
  pdf:{kind:'file',mime:'application/pdf'}, txt:{kind:'file',mime:'text/plain'},
  csv:{kind:'file',mime:'text/csv',aliases:['application/vnd.ms-excel']},
  doc:{kind:'file',mime:'application/msword'}, xls:{kind:'file',mime:'application/vnd.ms-excel'},
  ppt:{kind:'file',mime:'application/vnd.ms-powerpoint'},
  docx:{kind:'file',mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
  xlsx:{kind:'file',mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},
  pptx:{kind:'file',mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation'},
};
export function mediaSpec(name: string, mime: string, size: number, channel: Channel, voice = false, sticker = false) {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const spec = formats[ext];
  if (!spec || !Number.isInteger(size) || size < 1 || size > MAX_MEDIA_BYTES) return null;
  const reported = mime.toLowerCase().split(';')[0].trim();
  const kind: MediaKind = voice && ext === 'webm' ? 'audio' : sticker && ext === 'webp' ? 'sticker' : spec.kind;
  const canonical = voice && ext === 'webm' ? 'audio/webm' : spec.mime;
  if (reported && reported !== 'application/octet-stream' && reported !== canonical && !spec.aliases?.includes(reported)) return null;
  if (voice && (kind !== 'audio' || ext !== 'ogg')) return null;
  if (sticker && (channel !== 'whatsapp' || ext !== 'webp' || voice || size > 500 * 1024)) return null;
  if (channel === 'whatsapp') {
    if (kind === 'image' && !['jpg','jpeg','png'].includes(ext)) return null;
    if (kind === 'video' && !['mp4','3gp'].includes(ext)) return null;
    if (kind === 'audio' && !voice && !['mp3','ogg','aac','amr','m4a'].includes(ext)) return null;
    if ((kind === 'image' && size > 5 * 1024 * 1024) || (['video','audio'].includes(kind) && size > 16 * 1024 * 1024)) return null;
  }
  if (channel === 'instagram') {
    if (kind === 'file' || kind === 'sticker') return null;
    if (kind === 'image' && (!['jpg','jpeg','png'].includes(ext) || size > 8 * 1024 * 1024)) return null;
    if (kind === 'audio' && !['aac','m4a','wav','mp4'].includes(ext)) return null;
    if (kind === 'video' && !['mp4','mov','webm'].includes(ext)) return null;
  }
  if (kind === 'sticker' && !sticker) return null;
  return { kind, mime: canonical, ext, voiceNote: voice && channel === 'whatsapp' };
}
// Check the file header before the server marks an upload ready.
export function mediaHeaderMatches(ext: string, bytes: Uint8Array) {
  const at = (n: number, s: string) => [...s].every((c,i) => bytes[n+i] === c.charCodeAt(0));
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b && [3,5,7].includes(bytes[2]);
  if (['jpg','jpeg'].includes(ext)) return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (ext === 'png') return bytes[0] === 137 && at(1,'PNG') && bytes[4] === 13;
  if (ext === 'webp') return at(0,'RIFF') && at(8,'WEBP');
  if (ext === 'gif') return at(0,'GIF87a') || at(0,'GIF89a');
  if (['mp4','m4a','mov','3gp'].includes(ext)) return at(4,'ftyp');
  if (ext === 'webm') return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  if (ext === 'ogg') return at(0,'OggS');
  if (ext === 'wav') return at(0,'RIFF') && at(8,'WAVE');
  if (ext === 'amr') return at(0,'#!AMR');
  if (['mp3','aac'].includes(ext)) return at(0,'ID3') || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0);
  if (ext === 'pdf') return at(0,'%PDF-');
  if (['docx','xlsx','pptx'].includes(ext)) return zip;
  if (['doc','xls','ppt'].includes(ext)) return bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  if (['txt','csv'].includes(ext)) return bytes.length > 0 && !bytes.includes(0);
  return false;
}
