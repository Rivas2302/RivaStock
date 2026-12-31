import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export async function cleanupTeachingMedia(db:SupabaseClient):Promise<void>{
  // Expire the bounded feedback index even when no media needs cleanup.
  try{await db.rpc('ai_feedback_evidence_cleanup');}catch{/* Media cleanup remains independent. */}
  const {data,error}=await db.rpc('ai_teaching_media_cleanup');
  if(error||!Array.isArray(data)||!data.length)return;
  const rows=data.filter((x:{id?:unknown;path?:unknown})=>typeof x.id==='string'&&typeof x.path==='string'
    && /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/input$/i.test(x.path));
  if(!rows.length)return;
  const removed=await db.storage.from('ai-teaching-media').remove(rows.map((x:{path:string})=>x.path));
  if(!removed.error)await db.rpc('ai_teaching_media_cleanup',{p_ids:rows.map((x:{id:string})=>x.id)});
}
