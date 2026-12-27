import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { MEDIA_BUCKET, prepareMedia, readyMedia } from './omniMediaStorage.ts';
import { mediaSpec } from './omniMedia.ts';
import { isChannel } from './omnichannel.ts';

const extensions: Record<string,string> = {
  'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif',
  'audio/mpeg':'mp3','audio/mp4':'m4a','audio/ogg':'ogg','audio/aac':'aac','audio/wav':'wav',
  'audio/x-wav':'wav','audio/webm':'webm','audio/amr':'amr','video/mp4':'mp4','video/webm':'webm',
  'video/quicktime':'mov','video/3gpp':'3gp','application/pdf':'pdf','text/plain':'txt','text/csv':'csv',
  'application/msword':'doc','application/vnd.ms-excel':'xls','application/vnd.ms-powerpoint':'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':'pptx',
};
export async function forwardMessage(db:SupabaseClient,owner:string,actor:string,source:string,destination:string,key:string,
  loadAttachment:(index:number)=>Promise<Response>):Promise<string[]> {
  const {data:prior,error:pe}=await db.from('omni_forward_requests').select('source_id,destination_id,outbox_ids')
    .eq('owner_uid',owner).eq('request_key',key).maybeSingle();
  if (pe) throw new Error('db');
  if (prior) {
    if (prior.source_id !== source || prior.destination_id !== destination) throw new Error('key');
    return prior.outbox_ids as string[];
  }
  const {data:m,error:me}=await db.from('omni_messages').select('body,attachments,status')
    .eq('owner_uid',owner).eq('id',source).maybeSingle();
  const {data:conv,error:ce}=await db.from('omni_conversations').select('connection_id')
    .eq('owner_uid',owner).eq('id',destination).maybeSingle();
  if (me || ce || !m || !conv || m.status === 'deleted' || (m.body?.length ?? 0) > 4000 || !Array.isArray(m.attachments)) throw new Error('message');
  const {data:conn,error:ae}=await db.from('omni_connections').select('channel,status')
    .eq('owner_uid',owner).eq('id',conv.connection_id).maybeSingle();
  if (ae || !conn || !isChannel(conn.channel) || conn.status !== 'connected') throw new Error('connection');
  if (conn.channel === 'instagram' && (m.body?.length ?? 0) > 1000) throw new Error('format');
  const mediaIds:string[]=[];
  for (const a of m.attachments as Array<{index:number;type:string;filename?:string;mediaId?:string}>) {
    if (!Number.isInteger(a.index) || a.index < 0 || a.index > 19 || !['image','audio','video','file','sticker'].includes(a.type)) throw new Error('format');
    const res=await loadAttachment(a.index);
    if (!res.ok) throw new Error('media');
    const blob=await res.blob();
    let mime=(res.headers.get('X-Omni-Mime') ?? '').toLowerCase();
    if (mime === 'application/octet-stream' && a.type === 'file') {
      const fileExt=a.filename?.toLowerCase().split('.').pop();
      const match=Object.entries(extensions).find(([,extension])=>extension === fileExt);
      if (match) mime=match[0];
      else if (new TextDecoder().decode(await blob.slice(0,5).arrayBuffer()) === '%PDF-') mime='application/pdf';
    }
    const ext=extensions[mime];
    if (!ext) throw new Error('format');
    const filename=(a.filename?.replace(/[\\/\u0000-\u001f\u007f]/g,'_').slice(0,155).replace(/\.[^.]*$/,'') || 'adjunto') + '.' + ext;
    const sticker=a.type === 'sticker';
    let voice=false;
    if (a.mediaId && a.type === 'audio' && ext === 'ogg' && conn.channel === 'whatsapp') {
      const {data:original}=await db.from('omni_media_uploads').select('voice_note').eq('owner_uid',owner).eq('id',a.mediaId).maybeSingle();
      voice=original?.voice_note === true;
    }
    if (!mediaSpec(filename,mime,blob.size,conn.channel,voice,sticker)) throw new Error('format');
    const prepared=await prepareMedia(db,owner,destination,{filename,mime,size:blob.size,voice,sticker});
    const {error:ue}=await db.storage.from(MEDIA_BUCKET).upload(prepared.path,blob,{contentType:prepared.mime,upsert:false});
    if (ue) throw new Error('upload');
    await readyMedia(db,owner,prepared.id,destination);
    mediaIds.push(prepared.id);
  }
  const {data:ids,error}=await db.rpc('omni_queue_forward',{p_owner:owner,p_actor:actor,p_source:source,
    p_destination:destination,p_key:key,p_media:mediaIds});
  if (error || !Array.isArray(ids) || !ids.length) throw new Error('queue');
  return ids as string[];
}
