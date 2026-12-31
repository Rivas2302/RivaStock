import {rpc} from './omnichannel/api';
import {supabase} from './supabase';
import type {TeachingExtraction} from './teachingAttachment';

type MediaJob={id:string;status:'uploading'|'queued'|'processing'|'ready'|'failed'|'cancelled';path:string;text:string|null};
const formats:Record<string,{kind:'audio'|'video';mime:string}>={
  mp3:{kind:'audio',mime:'audio/mpeg'},wav:{kind:'audio',mime:'audio/wav'},ogg:{kind:'audio',mime:'audio/ogg'},
  m4a:{kind:'audio',mime:'audio/mp4'},mp4:{kind:'video',mime:'video/mp4'},mov:{kind:'video',mime:'video/quicktime'},
  webm:{kind:'video',mime:'video/webm'},
};
export function teachingMediaFormat(file:Pick<File,'name'|'type'>){
  const ext=file.name.split('.').at(-1)?.toLowerCase()??'';
  const format=formats[ext];
  if(ext==='webm'&&file.type.startsWith('audio/'))return {kind:'audio' as const,mime:'audio/webm'};
  if(ext==='mp4'&&file.type.startsWith('audio/'))return {kind:'audio' as const,mime:'audio/mp4'};
  return format;
}
function pause(ms:number,signal:AbortSignal):Promise<void>{
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const timer=window.setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
    const abort=()=>{window.clearTimeout(timer);reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
  });
}
export async function readTeachingMedia(file:File,signal:AbortSignal):Promise<TeachingExtraction>{
  const format=teachingMediaFormat(file);
  if(!format||file.size<1||file.size>16*1024*1024)throw new Error('Audio o video no compatible o superior a 16 MB.');
  signal.throwIfAborted();
  let job:MediaJob|null=null,ready=false;
  try{
    job=await rpc<MediaJob>('ai_teaching_media_manage',{p_action:'create',p_kind:format.kind});
    signal.throwIfAborted();
    const {error}=await supabase.storage.from('ai-teaching-media').upload(job.path,file,{contentType:format.mime,upsert:false});
    if(error)throw new Error('No se pudo subir el archivo privado.');
    signal.throwIfAborted();
    job=await rpc<MediaJob>('ai_teaching_media_manage',{p_action:'queue',p_id:job.id});
    const deadline=Date.now()+10*60_000;
    while(Date.now()<deadline){
      await pause(2500,signal);
      job=await rpc<MediaJob>('ai_teaching_media_manage',{p_action:'status',p_id:job.id});
      if(job.status==='ready'&&job.text){
        ready=true;
        return {text:job.text,notice:format.kind==='audio'
          ?'Transcripción local de los primeros 30 segundos. Revisá el texto antes de incorporarlo.'
          :'Análisis parcial de hasta tres fotogramas y los primeros 30 segundos de audio. Revisá el texto antes de incorporarlo.'};
      }
      if(job.status==='failed'||job.status==='cancelled')throw new Error('No se pudo extraer texto. Podés reintentar o escribirlo manualmente.');
    }
    throw new Error('El procesamiento tardó demasiado. Podés reintentar.');
  }finally{
    if(job){
      if(!ready)await rpc('ai_teaching_media_manage',{p_action:'cancel',p_id:job.id}).catch(()=>undefined);
      await supabase.storage.from('ai-teaching-media').remove([job.path]).catch(()=>undefined);
    }
  }
}
