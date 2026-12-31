import { useEffect, useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';

type Check = { candidate_id:string; simulation_id:string|null; status:string };
type Change = { id:string; status:string; simulation_id:string; expected:string|null; checks:Check[]; stale:boolean };
type Simulation = { status:string; error_code:string|null; result:{ current:Array<{question:string;answer:string}>;
  candidate:Array<{question:string;answer:string}> }|null };
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const field='block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm';
const sampleQuestions:Record<string,string>={
  ventas:'¿Cómo reviso una venta con garantía?\n¿Qué información necesito para preparar el pedido?',
  marketing:'¿Cómo preparo una publicación de este producto?\n¿Qué datos debo revisar antes de publicar?',
  stock:'¿Cómo verifico una diferencia de stock?\n¿Qué reviso antes de ajustar una variante?',
  administracion:'¿Cómo reviso un cobro pendiente?\n¿Qué datos necesito para revisar una factura?',
  interno:'¿Cómo aplico este procedimiento?\n¿Qué información necesito para continuar?',
};

export default function AIChangeReview({kind,payload,onApplied,onCancel}:{
  kind:'skill'|'model'; payload:Record<string,unknown>; onApplied:()=>void; onCancel:()=>void;
}) {
  const [questions,setQuestions]=useState(()=>sampleQuestions[String(payload.destination??'')]
    ??'¿Tenés auriculares S20?\n¿Tenés más opciones?');
  const [change,setChange]=useState<Change|null>(null),[simulation,setSimulation]=useState<Simulation|null>(null);
  const [expected,setExpected]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const id=change?.id, simId=change?.simulation_id;
  const waiting=!!change && !change.stale && (simulation?.status!=='completed' && !['failed','cancelled'].includes(simulation?.status??'')
    || change.checks.some(c=>['queued','processing'].includes(c.status)));
  useEffect(()=>{
    if(!id||!simId)return;
    let live=true;
    const refresh=()=>void Promise.all([
      rpc<Change>('ai_change_manage',{p_action:'get',p_id:id}),
      rpc<Simulation>('ai_teaching_simulation_manage',{p_action:'get',p_id:simId}),
    ]).then(([c,s])=>{if(live){setChange(c);setSimulation(s);}})
      .catch(()=>{if(live)setError('No se pudo consultar la prueba. Revisá la conexión.');});
    refresh();const timer=waiting?window.setInterval(refresh,5000):null;
    return ()=>{live=false;if(timer!==null)window.clearInterval(timer);};
  },[id,simId,waiting]);
  async function act(action:'create'|'review'|'apply'|'retry'|'cancel') {
    setBusy(true);setError('');
    try {
      const result=await rpc<Change>('ai_change_manage',{p_action:action,p_id:id??null,
        ...(action==='create'?{p_kind:kind,p_payload:payload,p_questions:questions.split('\n').map(q=>q.trim()).filter(Boolean)}:{}),
        ...(action==='review'?{p_expected:expected.trim()}: {})});
      if(action==='apply'){onApplied();return;}
      if(action==='cancel'){onCancel();return;}
      setChange(result);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo completar la revisión.');}
    finally{setBusy(false);}
  }
  async function cancel(){
    if(!id){onCancel();return;}
    await act('cancel');
  }
  const passed=change?.status==='reviewed'&&!change.stale&&change.checks.every(c=>c.status==='passed');
  return <section className="space-y-3 rounded-xl border border-[var(--line)] p-4" aria-label="Revisión del cambio">
    <h4 className="font-semibold">Probar antes de activar</h4>
    <p className="text-sm text-[var(--ink-muted)]">La versión actual sigue activa durante las pruebas. Las correcciones anteriores se vuelven a probar antes de aplicar.</p>
    {!change&&<><label className="block text-sm">Mensajes de prueba, uno por línea
      <textarea className={field} rows={4} value={questions} onChange={e=>setQuestions(e.target.value)}/></label>
      <button className={button} disabled={busy||!questions.trim()} onClick={()=>void act('create')}>Iniciar prueba</button></>}
    {change&&<>
      {simulation?.status==='queued'&&<p className="text-sm text-[var(--ink-muted)]">La prueba requiere el Bridge 2.4.17 y las funciones actualizadas.</p>}
      <p role="status" className="text-sm">{change.stale?'La configuración cambió. Cancelá e iniciá otra prueba.':
        'Prueba · '+(simulation?.status??'queued')}</p>
      {simulation?.result&&<div className="grid gap-3 md:grid-cols-2">{(['current','candidate'] as const).map(side=><div key={side} className="space-y-2">
        <h5 className="text-sm font-semibold">{side==='current'?'Actual':'Propuesta'}</h5>
        {simulation.result?.[side].map((t,i)=><div key={i} className="rounded-lg border border-[var(--line)] p-2 text-sm">
          <p>{t.question}</p><p className="whitespace-pre-wrap">{t.answer}</p></div>)}</div>)}</div>}
      {simulation?.status==='completed'&&change.status==='testing'&&!change.stale&&<>
        <label className="block text-sm">Frase esperada en la propuesta
          <input className={field} value={expected} maxLength={160} onChange={e=>setExpected(e.target.value)}/></label>
        <button className={button} disabled={busy||expected.trim().length<2} onClick={()=>void act('review')}>Confirmar revisión</button></>}
      {change.status==='reviewed'&&<>
        <p className="text-sm">Correcciones anteriores · {change.checks.filter(c=>c.status==='passed').length}/{change.checks.length} aprobadas</p>
        {change.checks.filter(c=>c.status!=='passed').map(c=><p className="text-sm" key={c.candidate_id}>{c.candidate_id} · {c.status}</p>)}
        {change.checks.some(c=>['failed','cancelled'].includes(c.status))&&
          <button className={button} disabled={busy||change.stale} onClick={()=>void act('retry')}>Repetir fallidas</button>}
        <button className={button} disabled={busy||!passed} onClick={()=>void act('apply')}>Activar cambio</button>
      </>}
    </>}
    <button className={button} disabled={busy} onClick={()=>void cancel()}>Cancelar</button>
    {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
  </section>;
}
