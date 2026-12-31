import { useEffect, useRef, useState } from 'react';
import { readTeachingAttachment, type TeachingExtraction } from '../../lib/teachingAttachment';
import { readTeachingMedia, teachingMediaFormat } from '../../lib/teachingMedia';

type Recognition={lang:string;continuous:boolean;interimResults:boolean;start:()=>void;stop:()=>void;abort:()=>void;
  onresult:((e:{results:ArrayLike<ArrayLike<{transcript:string}>>;resultIndex:number})=>void)|null;
  onerror:((e:{error:string})=>void)|null;onend:(()=>void)|null};
type SpeechWindow=Window & {SpeechRecognition?:new()=>Recognition;webkitSpeechRecognition?:new()=>Recognition};
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';

export default function TeachingInputTools({onApply}:{onApply:(text:string)=>boolean}) {
  const input=useRef<HTMLInputElement>(null);
  const controller=useRef<AbortController|null>(null);
  const speech=useRef<Recognition|null>(null);
  const [extract,setExtract]=useState<TeachingExtraction|null>(null);
  const [busy,setBusy]=useState(false);
  const [recording,setRecording]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>()=>{controller.current?.abort();speech.current?.abort();},[]);
  async function read(file:File) {
    controller.current?.abort();
    const c=new AbortController();controller.current=c;setBusy(true);setError('');setExtract(null);
    try {const result=await (teachingMediaFormat(file)?readTeachingMedia(file,c.signal):readTeachingAttachment(file,c.signal));if(!c.signal.aborted)setExtract(result);}
    catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'No se pudo leer el archivo.');}
    finally{if(controller.current===c)setBusy(false);}
  }
  function cancel(){controller.current?.abort();controller.current=null;setBusy(false);setExtract(null);setError('');}
  function dictate(){
    if(recording){speech.current?.stop();return;}
    const api=(window as SpeechWindow).SpeechRecognition??(window as SpeechWindow).webkitSpeechRecognition;
    if(!api){setError('El dictado no está disponible en este navegador. Podés escribir el mensaje.');return;}
    const r=new api();speech.current=r;r.lang='es-AR';r.continuous=false;r.interimResults=false;
    r.onresult=e=>{
      const text=Array.from({length:e.results.length-e.resultIndex},(_,i)=>e.results[e.resultIndex+i][0].transcript).join(' ').trim();
      if(text)setExtract({text,notice:'Revisá la transcripción antes de incorporarla.'});
    };
    r.onerror=e=>setError('No se pudo dictar ('+e.error+'). Revisá el permiso del micrófono.');
    r.onend=()=>{setRecording(false);speech.current=null;};
    try{r.start();setRecording(true);setError('');}catch{setError('No se pudo iniciar el dictado.');}
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <input ref={input} type="file" accept=".pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp,.mp3,.wav,.ogg,.m4a,.mp4,.mov,.webm" className="sr-only"
        onChange={e=>{const f=e.target.files?.[0];if(f)void read(f);e.target.value='';}}/>
      <button type="button" className={button} disabled={busy||recording} onClick={()=>input.current?.click()}>Leer archivo</button>
      <button type="button" className={button} disabled={busy} onClick={dictate}>{recording?'Detener dictado':'Dictar'}</button>
    </div>
    <p className="text-xs text-[var(--ink-muted)]">El dictado puede usar el reconocimiento del navegador. Los documentos se leen en este dispositivo. El audio y video se procesan en el Bridge mediante almacenamiento privado temporal, hasta 16 MB.</p>
    {busy && <p role="status">Procesando archivo… <button type="button" onClick={cancel}>Cancelar</button></p>}
    {extract && <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
      <p className="text-xs text-[var(--ink-muted)]">{extract.notice}</p>
      <textarea aria-label="Texto extraído para revisar" className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm"
        rows={5} value={extract.text} onChange={e=>setExtract({...extract,text:e.target.value})}/>
      <div className="flex gap-2"><button type="button" className={button} disabled={!extract.text.trim()}
        onClick={()=>{if(onApply(extract.text.trim())){setExtract(null);setError('');}else setError('El mensaje debe tener hasta 1.200 caracteres. Acortá el texto antes de incorporarlo.');}}>Incorporar al mensaje</button>
        <button type="button" className={button} onClick={cancel}>Descartar</button></div>
    </div>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </div>;
}
