import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { mediaHeaderMatches, mediaSpec, type MediaKind } from './omniMedia.ts';
import { isChannel } from './omnichannel.ts';

export const MEDIA_BUCKET = 'omni-private-media';
export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export async function prepareMedia(db: SupabaseClient, owner: string, conversation: string, input: Record<string,unknown>) {
  const {data: conv,error: ce} = await db.from('omni_conversations').select('connection_id')
    .eq('owner_uid',owner).eq('id',conversation).maybeSingle();
  if (ce || !conv) throw new Error('conversation');
  const {data: conn,error: ae} = await db.from('omni_connections').select('channel,status')
    .eq('owner_uid',owner).eq('id',conv.connection_id).maybeSingle();
  if (ae || !conn || !isChannel(conn.channel) || conn.status !== 'connected') throw new Error('connection');
  const filename = typeof input.filename === 'string' ? input.filename.trim().replace(/[\\/\u0000-\u001f\u007f]/g,'_').slice(0,180) : '';
  const spec = mediaSpec(filename,typeof input.mime === 'string' ? input.mime : '',Number(input.size),conn.channel,
    input.voice === true,input.sticker === true);
  if (!filename || !spec) throw new Error('format');
  const {count,error: countError} = await db.from('omni_media_uploads').select('id',{count:'exact',head:true})
    .eq('owner_uid',owner).eq('state','pending').gt('created_at',new Date(Date.now()-86400000).toISOString());
  if (countError || (count ?? 0) >= 30) throw new Error('limit');
  const id = crypto.randomUUID(), path = owner + '/' + conversation + '/' + id + '.' + spec.ext;
  const {error} = await db.from('omni_media_uploads').insert({id,owner_uid:owner,conversation_id:conversation,
    storage_path:path,filename,mime:spec.mime,size_bytes:Number(input.size),kind:spec.kind,voice_note:spec.voiceNote});
  if (error) throw new Error('db');
  const {data: signed,error: se} = await db.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path,{upsert:false});
  if (se || !signed) throw new Error('upload');
  return {id,path,token:signed.token,mime:spec.mime};
}
export async function readStoredMedia(db: SupabaseClient, owner: string, id: string, conversation?: string, requireReady = true) {
  let query = db.from('omni_media_uploads').select('*').eq('owner_uid',owner).eq('id',id);
  if (conversation) query = query.eq('conversation_id',conversation);
  const {data: row,error} = await query.maybeSingle();
  if (error || !row || (requireReady && row.state !== 'ready')) throw new Error('media');
  const {data: blob,error: de} = await db.storage.from(MEDIA_BUCKET).download(row.storage_path);
  if (de || !blob || blob.size !== row.size_bytes) throw new Error('media');
  const ext = String(row.storage_path).split('.').pop() ?? '';
  const head = new Uint8Array(await blob.slice(0,64).arrayBuffer());
  if (!mediaHeaderMatches(ext,head)) throw new Error('format');
  const opusAt = new TextDecoder('latin1').decode(head).indexOf('OpusHead');
  if (row.voice_note && (opusAt < 0 || head[opusAt + 9] !== 1)) throw new Error('format');
  if (row.kind === 'sticker' && blob.size > 100 * 1024 && !new TextDecoder('latin1').decode(head).includes('ANIM')) throw new Error('format');
  return {row: row as { id:string; filename:string; mime:string; kind:MediaKind; voice_note:boolean; state:string; storage_path:string },blob};
}
export async function readyMedia(db: SupabaseClient, owner: string, id: string, conversation: string) {
  const {row} = await readStoredMedia(db,owner,id,conversation,false);
  if (row.state !== 'ready') {
    const {error} = await db.from('omni_media_uploads').update({state:'ready'}).eq('owner_uid',owner)
      .eq('conversation_id',conversation).eq('id',id).eq('state','pending');
    if (error) throw new Error('db');
  }
  return {ok:true};
}
export async function cleanupMedia(db: SupabaseClient) {
  const {data: rows,error} = await db.rpc('omni_media_cleanup_candidates');
  if (error) return;
  for (const row of rows ?? []) {
    const {count,error: oe} = await db.from('omni_outbox').select('id',{count:'exact',head:true}).eq('media_id',row.id);
    if (oe || count) continue;
    const {error: se} = await db.storage.from(MEDIA_BUCKET).remove([row.storage_path]);
    if (!se) await db.from('omni_media_uploads').delete().eq('id',row.id);
  }
}
