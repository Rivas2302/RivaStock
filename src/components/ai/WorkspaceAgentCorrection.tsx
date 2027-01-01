import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { rpc } from '../../lib/omnichannel/api';
import type { WorkspaceAgent } from '../../lib/aiWorkspaceChats';
import { correctionPrompt, hasDuplicateGoalLines, hasSensitiveCorrectionText } from '../../lib/workspaceCorrection';

const TeachingInputTools=lazy(()=>import('../omnichannel/TeachingInputTools'));

type Profile = WorkspaceAgent & { revision:number };
type Change = {id:string; previous_goal:string; next_goal:string; revision:number; created_at:string};
type Result = {profile:Profile; history:Change[]};

export default function WorkspaceAgentCorrection({chatId, response, onClose, onSaved, onDiscuss, onTeachAttention, attentionOnly=false}: {
  chatId:string; response:string; onClose:()=>void; onSaved:()=>void; onDiscuss:(text:string)=>void;
  onTeachAttention?:(text:string)=>void; attentionOnly?:boolean;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [result,setResult]=useState<Result|null>(null);
  const [goal,setGoal]=useState('');
  const [instruction,setInstruction]=useState('');
  const [excerpt,setExcerpt]=useState(response.slice(0,2000));
  const [attachment,setAttachment]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [review,setReview]=useState(false);
  useEffect(()=>{
    const element=dialog.current;
    if(element&&!element.open)element.showModal();
    if(attentionOnly)return;
    let live=true;
    void rpc<Result>('ai_workspace_agent_correction',{p_action:'list',p_chat:chatId}).then(value=>{
      if(live){setResult(value);setGoal(value.profile.goal);}
    }).catch(cause=>{if(live)setError(cause instanceof Error?cause.message:'No se pudo cargar el agente.');});
    return ()=>{live=false;};
  },[chatId,attentionOnly]);
  async function change(action:'save'|'restore', id:string|null=null) {
    if(!result||busy)return;
    if(action==='save'&&hasSensitiveCorrectionText(goal)){setError('Quitá datos personales y credenciales antes de guardar.');return;}
    if(action==='save'&&hasDuplicateGoalLines(goal)){setError('El objetivo repite una regla. Quitá la línea duplicada.');return;}
    setBusy(true);setError('');
    try {
      const next=await rpc<Result>('ai_workspace_agent_correction',{
        p_action:action,p_chat:chatId,p_revision:result.profile.revision,
        p_goal:action==='save'?goal:null,p_restore:id,
      });
      setResult(next);setGoal(next.profile.goal);setReview(false);setInstruction('');onSaved();
    } catch(cause){setError(cause instanceof Error?cause.message:'No se pudo guardar el cambio.');}
    finally{setBusy(false);}
  }
  const field='w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] p-3 text-sm';
  const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
  function discuss() {
    if(!result||!instruction.trim())return;
    if(hasSensitiveCorrectionText([excerpt,instruction,attachment,result.profile.goal].join('\n'))) {
      setError('Quitá teléfonos, correos y credenciales antes de continuar.');return;
    }
    onDiscuss(correctionPrompt({response:excerpt,goal:result.profile.goal,instruction,attachment}));
  }
  return <dialog ref={dialog} onClose={onClose} aria-labelledby="agent-correction-title"
    className="m-auto max-h-[90dvh] w-[min(38rem,calc(100%-1.5rem))] overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 text-[var(--ink)] shadow-xl backdrop:bg-black/50">
    <header className="flex items-start gap-3"><div className="flex-1"><h2 id="agent-correction-title" className="text-lg font-bold">{attentionOnly?'Corregir para Atención':'Corregir al agente'}</h2>
      <p className="text-sm text-[var(--ink-muted)]">Revisá el alcance antes de guardar una conducta permanente.</p></div>
      <button type="button" onClick={onClose} aria-label="Cerrar corrección" className={button}><X size={17}/></button></header>
    <details className="my-3 text-sm" open><summary className="cursor-pointer font-semibold">Respuesta que querés corregir</summary>
      <label className="mt-2 block space-y-1"><span>Revisá y quitá datos personales antes de enviarla.</span>
        <textarea className={field} rows={3} maxLength={2000} value={excerpt} onChange={e=>setExcerpt(e.target.value)}/></label></details>
    {error&&<p role="alert" className="my-3 text-sm text-[var(--danger-ink)]">{error}</p>}
    {result||attentionOnly?<div className="space-y-3">
      <p className="text-sm font-semibold">{attentionOnly?'Destino · Atención al cliente':'Agente '+result?.profile.name}</p>
      <label className="block space-y-1 text-sm"><span>Qué debería hacer</span><textarea className={field} rows={3} maxLength={700}
        value={instruction} onChange={e=>setInstruction(e.target.value)} placeholder="Describí la conducta esperada sin datos de clientes."/></label>
      <form onSubmit={e=>e.preventDefault()}>
        <Suspense fallback={<p role="status">Cargando adjuntos.</p>}><TeachingInputTools workspace onApply={text=>{
          if(text.length>3000)return false;
          setAttachment(text);return true;
        }}/></Suspense>
      </form>
      {attachment&&<label className="block space-y-1 text-sm"><span>Texto extraído, solo para esta corrección</span>
        <textarea className={field} rows={4} maxLength={3000} value={attachment} onChange={e=>setAttachment(e.target.value)}/>
        <button type="button" className={button} onClick={()=>setAttachment('')}>Quitar texto</button></label>}
      {!attentionOnly&&<button type="button" className={button} disabled={!instruction.trim()||busy}
        onClick={discuss}>Trabajar la corrección en el chat</button>}
      {onTeachAttention&&<button type="button" className={button} disabled={!instruction.trim()||busy} onClick={()=>{
        const text=['Corrección para Atención al cliente.','Respuesta incorrecta: '+excerpt,
          'Conducta esperada: '+instruction,...(attachment?['Texto revisado de captura: '+attachment]:[])].join('\n');
        if(hasSensitiveCorrectionText(text)){setError('Quitá teléfonos, correos y credenciales antes de continuar.');return;}
        if(text.length>1200){setError('Acortá el texto a 1.200 caracteres para el entrenamiento de Atención.');return;}
        onTeachAttention(text);
      }}>Preparar enseñanza para Atención</button>}
      {result&&<><button type="button" className={button} disabled={!instruction.trim()||busy}
        onClick={()=>{
          const current=result.profile.goal.trim(), next=instruction.trim();
          if(current.toLocaleLowerCase().includes(next.toLocaleLowerCase())){setError('Esa conducta ya figura en el objetivo.');return;}
          if((current+'\n'+next).length>1200||hasSensitiveCorrectionText(next)){setError('Revisá la extensión y los datos personales de la corrección.');return;}
          setError('');setGoal(current+'\n'+next);setReview(true);
        }}>Preparar cambio de objetivo</button>
      {review&&<section className="space-y-2 rounded-lg border border-[var(--line)] p-3">
        <p className="text-sm font-semibold">Cambio permanente para {result.profile.name}</p>
        <p className="text-xs font-semibold text-[var(--ink-muted)]">Objetivo actual</p><p className="whitespace-pre-wrap text-sm">{result.profile.goal}</p>
        <label className="block space-y-1 text-sm"><span>Objetivo propuesto</span><textarea className={field} rows={5} maxLength={1200} value={goal} onChange={e=>setGoal(e.target.value)}/></label>
        <button type="button" className={button+' bg-[var(--action-bg)] text-[var(--action-ink)]'} disabled={busy||goal.trim().length<2||goal.trim()===result.profile.goal}
          onClick={()=>void change('save')}>Aprobar y guardar</button>
      </section>}
      {result.history[0]?.revision===result.profile.revision&&<button type="button" className={button} disabled={busy}
        onClick={()=>{if(window.confirm('¿Restaurar el objetivo anterior de este agente?'))void change('restore',result.history[0].id);}}>Restaurar objetivo anterior</button>}
      </>}
    </div>:!error&&<p role="status" className="text-sm">Cargando agente.</p>}
  </dialog>;
}
