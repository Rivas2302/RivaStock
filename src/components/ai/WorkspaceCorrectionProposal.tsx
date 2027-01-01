import { useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';
import { hasDuplicateGoalLines, hasSensitiveCorrectionText, type CorrectionProposal } from '../../lib/workspaceCorrection';
import type { WorkspaceAgent } from '../../lib/aiWorkspaceChats';

type ProfileResult = { profile: WorkspaceAgent & { revision: number } };
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-semibold disabled:opacity-50';

export default function WorkspaceCorrectionProposal({ proposal: p, chatId, messageId, canWrite }: {
  proposal: CorrectionProposal; chatId: string; messageId: string; canWrite: boolean;
}) {
  const [profile,setProfile]=useState<ProfileResult['profile']|null>(null);
  const [goal,setGoal]=useState(p.proposedGoal??'');
  const [ack,setAck]=useState(false);
  const [review,setReview]=useState(false);
  const [busy,setBusy]=useState(false);
  const [done,setDone]=useState('');
  const [error,setError]=useState('');
  async function open() {
    setBusy(true);setError('');
    try {
      if(p.kind==='goal') {
        const r=await rpc<ProfileResult>('ai_workspace_agent_correction',{p_action:'list',p_chat:chatId});
        if(r.profile.goal!==p.previousGoal){setError('El objetivo cambió o la propuesta no coincide con la versión vigente. Pedí una nueva corrección.');return;}
        setProfile(r.profile);
      }
      setReview(true);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo revisar la propuesta.');}
    finally{setBusy(false);}
  }
  async function approve() {
    if(busy||!canWrite||!review)return;
    if(hasSensitiveCorrectionText([goal,p.scope,p.reason,p.reproduction,p.expected,p.actual].join('\n'))) {
      setError('Quitá datos personales y credenciales antes de guardar.');return;
    }
    if(p.kind==='goal'&&hasDuplicateGoalLines(goal)){setError('El objetivo repite una regla. Quitá la línea duplicada.');return;}
    setBusy(true);setError('');
    try {
      if(p.kind==='goal' && profile) {
        await rpc('ai_workspace_agent_correction',{p_action:'save',p_chat:chatId,p_revision:profile.revision,p_goal:goal.trim(),p_restore:null});
        setDone('Objetivo actualizado. Podés restaurarlo desde Corregir agente.');
      } else if(p.kind==='technical') {
        const id=await rpc<string>('ai_workspace_report_issue',{p_chat:chatId,p_message:messageId,p_scope:p.scope,p_reason:p.reason,
          p_reproduction:p.reproduction,p_expected:p.expected,p_actual:p.actual});
        setDone('Incidencia registrada · '+id);
      }
      setReview(false);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo guardar la propuesta.');}
    finally{setBusy(false);}
  }
  return <section className="mt-3 space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm" aria-label="Propuesta de corrección">
    <p className="font-bold">Corrección · {p.kind==='goal'?'Objetivo del agente':p.kind==='technical'?'Incidencia técnica':'Solo esta conversación'}</p>
    <p><strong>Alcance.</strong> {p.scope}</p><p><strong>Motivo.</strong> {p.reason}</p><p><strong>Ejemplo.</strong> {p.example}</p>
    {p.kind==='technical'&&<><p><strong>Pasos.</strong> {p.reproduction}</p><p><strong>Esperado.</strong> {p.expected}</p><p><strong>Observado.</strong> {p.actual}</p></>}
    {p.kind==='goal'&&p.conflict&&<p className="text-[var(--danger-ink)]">Regla a revisar · {p.conflict}</p>}
    {done&&<p role="status">{done}</p>}
    {error&&<p role="alert" className="text-[var(--danger-ink)]">{error}</p>}
    {canWrite&&p.kind!=='conversation'&&!done&&!review&&<button className={button} disabled={busy} onClick={()=>void open()}>Revisar propuesta</button>}
    {review&&<div className="space-y-2 border-t border-[var(--line)] pt-2">
      {p.kind==='goal'&&<><p className="text-xs font-semibold">Objetivo vigente · versión {profile?.revision}</p><p className="whitespace-pre-wrap">{profile?.goal}</p>
        <label className="block text-xs font-semibold">Objetivo propuesto<textarea className="mt-1 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] p-2 text-sm"
          maxLength={1200} rows={5} value={goal} onChange={e=>{setGoal(e.target.value);setAck(false);}}/></label></>}
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>
        Revisé el alcance, los datos y {p.kind==='goal'?'la diferencia con el objetivo vigente':'los pasos reproducibles'}.</label>
      <button className={button} disabled={busy||!ack||(p.kind==='goal'&&(!goal.trim()||goal.trim()===profile?.goal))} onClick={()=>void approve()}>
        {p.kind==='goal'?'Aprobar y guardar':'Registrar incidencia'}</button>
      <button className={button} disabled={busy} onClick={()=>{setReview(false);setAck(false);}}>Cancelar</button>
    </div>}
  </section>;
}
