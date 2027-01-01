import {rpc} from './omnichannel/api';
import {supabase} from './supabase';
const MAX_BYTES=10*1024*1024;
export function isTeachingImage(file:Pick<File,'name'|'type'>):boolean{
  return /^image\/(png|jpeg|webp)$/.test(file.type)||/\.(png|jpe?g|webp)$/i.test(file.name);
}
export async function teachingImageMime(file:File):Promise<string>{
  if(file.size<1||file.size>MAX_BYTES)throw new Error('La imagen debe pesar hasta 10 MB.');
  const b=new Uint8Array(await file.slice(0,12).arrayBuffer());
  if(b[0]===137&&b[1]===80&&b[2]===78&&b[3]===71&&b[4]===13&&b[5]===10&&b[6]===26&&b[7]===10)return 'image/png';
  if(b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';
  if(String.fromCharCode(...b.slice(0,4))==='RIFF'&&String.fromCharCode(...b.slice(8,12))==='WEBP')return 'image/webp';
  throw new Error('La imagen no es PNG, JPG o WebP válida.');
}
export async function submitTrainingImage<T>(file:File,text:string,replace:string|null,source:string|null):Promise<T>{
  const mime=await teachingImageMime(file);
  const job=await rpc<{id:string;path:string}>('ai_training_image_create',{});
  let submitted=false;
  try{
    const {error}=await supabase.storage.from('ai-teaching-media').upload(job.path,file,{contentType:mime,upsert:false});
    if(error)throw new Error('No se pudo subir la imagen privada.');
    const result=await rpc<T>('ai_training_image_submit',{p_image:job.id,p_text:text,p_replace:replace,p_source:source});
    submitted=true;
    return result;
  }finally{
    if(!submitted){
      // If the server had already committed, attached jobs cannot be cancelled or removed.
      await rpc('ai_teaching_media_manage',{p_action:'cancel',p_id:job.id}).catch(()=>undefined);
      await supabase.storage.from('ai-teaching-media').remove([job.path]).catch(()=>undefined);
    }
  }
}

export async function submitChatImage<T>(file:File,args:{
  chatId:string|null; key:string; provider:string; text:string; business:boolean; project:boolean;
  model:string|null; effort:string|null;
}):Promise<T>{
  const mime=await teachingImageMime(file);
  const job=await rpc<{id:string;path:string}>('ai_training_image_create',{});
  try{
    const {error}=await supabase.storage.from('ai-teaching-media').upload(job.path,file,{contentType:mime,upsert:false});
    if(error)throw new Error('No se pudo subir la imagen privada.');
    return await rpc<T>('ai_send_chat_image_message',{
      p_image:job.id,p_idempotency_key:args.key,p_provider:args.provider,p_input:args.text,
      p_include_business_context:args.business,p_include_project_context:args.project,
      p_model_id:args.model,p_reasoning_effort:args.effort,p_chat_id:args.chatId,
    });
  }catch(error){
    // Cancellation only succeeds for an unsubmitted upload. A lost response may have committed.
    await rpc('ai_teaching_media_manage',{p_action:'cancel',p_id:job.id}).catch(()=>undefined);
    throw error;
  }
}
