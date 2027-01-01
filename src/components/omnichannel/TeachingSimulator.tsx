import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FlaskConical, Send, AlertCircle } from 'lucide-react';
import { rpc } from '../../lib/omnichannel/api';

type Turn = { id:string; proposal:string|null; status:string };
type TestTurn = { question:string; answer:string; selected_ids:string[]; shown_ids:string[] };
type Simulation = { id:string; status:string; model:string; error_code:string|null;
  source_versions:Array<{teaching_id:string;version_id:string}>; candidate_id:string|null;
  result:{fixture:string;current:TestTurn[];candidate:TestTurn[]}|null };
type Regression = { simulation_id:string; expected:string; valid:boolean; batch_ready:boolean;
  checks:Array<{prior_candidate_id:string;simulation_id:string|null;status:string}> };
const example='Busco auriculares hasta $30.000\n¿Tenés más opciones?';
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const failureHelp:Record<string,string>={
  context_failed:'No se pudo preparar el contexto. Revisá las fuentes de la prueba y volvé a iniciarla.',
  provider_failed:'El proveedor no pudo responder. Revisá la conexión y la sesión del Bridge.',
  response_unverified:'La respuesta no superó la validación de fuentes y precios. Revisá la conversación y las reglas.',
  save_failed:'La respuesta no pudo guardarse. Revisá la conexión antes de volver a probar.',
  cancelled:'La prueba se canceló o venció mientras estaba en curso.',
};

export default function TeachingSimulator() {
  const [params,setParams]=useSearchParams();
  const id=params.get('prueba');
  const [candidate,setCandidate]=useState(params.get('propuesta')??'');
  const [questions,setQuestions]=useState(example);
  const [turns,setTurns]=useState<Turn[]>([]);
  const [simulation,setSimulation]=useState<Simulation|null>(null);
  const [expected,setExpected]=useState('');
  const [reviewed,setReviewed]=useState(false);
  const [regression,setRegression]=useState<Regression|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const simulationPending=simulation?.id!==id || ['queued','processing'].includes(simulation?.status??'');
  const checksPending=regression?.checks?.some(c=>['queued','processing'].includes(c.status))??false;
  useEffect(()=>{
    void rpc<Turn[]>('omni_training_manage',{p_action:'list'}).then(setTurns)
      .catch(()=>setError('No se pudieron cargar las propuestas.'));
  },[]);
  useEffect(()=>{
    if (!id) { setSimulation(null); return; }
    let live=true;
    const refresh=()=>void rpc<Simulation>('ai_teaching_simulation_manage',{p_action:'get',p_id:id})
      .then(s=>{if(live){setSimulation(s);setError('');}})
      .catch(()=>{if(live)setError('No se pudo consultar la prueba. Revisá la conexión.');});
    refresh();
    const timer=simulationPending?window.setInterval(refresh,5000):null;
    return ()=>{live=false;if(timer!==null)window.clearInterval(timer);};
  },[id,simulationPending]);
  useEffect(()=>{
    const candidateId=simulation?.candidate_id;
    if (!candidateId || simulation?.status!=='completed') {setReviewed(false);setRegression(null); return;}
    let live=true,initialized=false;
    const refresh=()=>void rpc<Regression|null>('ai_teaching_regression_manage',{p_action:'get',p_candidate:candidateId})
      .then(r=>{if(live){setRegression(r);setReviewed(!!r?.valid && !!r.batch_ready && r.simulation_id===simulation?.id);
        if(!initialized && r?.valid && r.simulation_id===simulation?.id)setExpected(r.expected);initialized=true;}})
      .catch(()=>{if(live)setError('No se pudo consultar la revisión de la prueba.');});
    refresh();const timer=checksPending?window.setInterval(refresh,5000):null;
    return ()=>{live=false;if(timer!==null)window.clearInterval(timer);};
  },[simulation?.id,simulation?.candidate_id,simulation?.status,checksPending]);
  async function review() {
    if(!simulation?.candidate_id || !expected.trim())return;
    setBusy(true);setError('');
    try {
      await rpc('ai_teaching_regression_manage',{p_action:'review',p_candidate:simulation.candidate_id,
        p_simulation:simulation.id,p_expected:expected.trim()});
      const r=await rpc<Regression|null>('ai_teaching_regression_manage',{p_action:'get',p_candidate:simulation.candidate_id});
      setRegression(r);setReviewed(!!r?.valid && !!r.batch_ready);
    } catch(e) {setError(e instanceof Error?e.message:'No se pudo guardar la revisión.');}
    finally {setBusy(false);}
  }
  async function start() {
    setBusy(true);setError('');
    try {
      const s=await rpc<Simulation>('ai_teaching_simulation_manage',{
        p_action:'create',p_candidate:candidate||null,
        p_questions:questions.split('\n').map(q=>q.trim()).filter(Boolean),
      });
      setSimulation(s);setParams({prueba:s.id,...(candidate?{propuesta:candidate}:{})},{replace:true});
    } catch(e) {setError(e instanceof Error?e.message:'No se pudo iniciar la prueba.');}
    finally {setBusy(false);}
  }
  async function cancel() {
    if(!id)return;
    try {setSimulation(await rpc<Simulation>('ai_teaching_simulation_manage',{p_action:'cancel',p_id:id}));}
    catch {setError('No se pudo cancelar la prueba.');}
  }
  return <section className="space-y-4">
    <div className="flex items-start gap-3"><span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><FlaskConical size={23}/></span><div><h2 className="text-lg font-bold">Probar una conversación</h2><p className="text-sm text-[var(--ink-muted)]">Luna responde a varios mensajes seguidos usando un catálogo ficticio. No se envían mensajes ni se crean pedidos.</p></div></div>
    <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
    <label className="block space-y-1 text-sm">Propuesta para comparar
      <select className="block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2" value={candidate} onChange={e=>setCandidate(e.target.value)}>
        <option value="">Solo probar reglas vigentes</option>
        {turns.filter(t=>t.status==='proposed').map(t=><option key={t.id} value={t.id}>{t.proposal}</option>)}
      </select>
    </label>
    <label className="block space-y-1 text-sm">Mensajes del cliente, uno por línea
      <textarea className="block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3" rows={5}
        value={questions} onChange={e=>setQuestions(e.target.value)}/>
    </label>
    <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-[var(--ink-muted)]">Ejemplos:</span>
      <button className={button} onClick={()=>setQuestions(example)}>Productos y continuidad</button>
      <button className={button} onClick={()=>setQuestions('¿Tienen auriculares S20?\nMe interesa el rosa.\n¿Me lo podrías mandar?\nSoy de General Pico.')}>Contexto y envío</button>
      <button className={button} onClick={()=>setQuestions('¿Tenés parlantes?\n¿El primero está disponible?\n¿Puedo ir a retirarlo?')}>Stock y retiro</button>
    </div>
    <button className={button+' inline-flex items-center gap-2 bg-[var(--action-bg)] text-[var(--action-ink)]'} disabled={busy || !questions.trim() || !!id&&simulationPending} onClick={()=>void start()}><Send size={15}/> {busy?'Iniciando…':'Iniciar prueba'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {simulation && <div className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <p role="status">Estado · {({queued:'En espera',processing:'En curso',completed:'Completada',failed:'Falló',cancelled:'Cancelada'} as Record<string,string>)[simulation.status]} · {simulation.model}</p>
      {['queued','processing'].includes(simulation.status) && <button className={button} onClick={()=>void cancel()}>Cancelar</button>}
      {simulation.status==='failed' && <div role="alert" className="flex items-start gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface-muted)] p-3"><AlertCircle size={18} className="shrink-0"/><div><p className="font-semibold">No se obtuvo una respuesta validada</p><p className="mt-1 text-sm text-[var(--ink-muted)]">{failureHelp[simulation.error_code??'']??'El resultado no se considera aprobado. Revisá la conexión del Bridge y volvé a probar.'}</p><Link to="/ia?view=connection" className="mt-2 inline-flex text-sm font-semibold text-[var(--brand)]">Ver conexión</Link><details className="mt-2 text-xs"><summary>Detalle técnico</summary>{simulation.error_code??'Sin código de error'}</details></div></div>}
      {simulation.result && <div className={`grid gap-4 ${simulation.candidate_id?'md:grid-cols-2':''}`}>
        {(simulation.candidate_id?(['current','candidate'] as const):(['current'] as const)).map(side=><div key={side} className="space-y-3">
          <h3 className="font-semibold">{side==='current'?'Actual':'Con el cambio'}</h3>
          {simulation.result?.[side].map((t,i)=><article key={i} className="space-y-1 rounded-lg border border-[var(--line)] p-3 text-sm">
            <div className="ml-auto max-w-[90%] rounded-xl bg-[var(--brand-soft)] p-3"><span className="mb-1 block text-xs font-semibold">Cliente</span>{t.question}</div><div className="mr-auto max-w-[95%] whitespace-pre-wrap rounded-xl bg-[var(--surface-muted)] p-3"><span className="mb-1 block text-xs font-semibold">Asistente</span>{t.answer}</div>
            <details className="text-xs text-[var(--ink-muted)]"><summary>{t.selected_ids.length} productos consultados · {t.shown_ids.length} mencionados</summary>{t.selected_ids.join(', ')||'Ninguno'}</details>
          </article>)}
        </div>)}
      </div>}
      {simulation.result && <details className="text-sm"><summary>Versiones vigentes usadas</summary>
        {simulation.source_versions.map(v=><p key={v.version_id}>{v.version_id}</p>)}
      </details>}
      {simulation.status==='completed' && simulation.candidate_id && !regression?.checks?.some(c=>c.simulation_id===simulation.id) && <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
        <h3 className="font-semibold">Revisar la corrección</h3>
        <p className="text-sm">Después de comparar ambas respuestas, indicá una frase que deba aparecer con el cambio. La prueba y sus versiones quedarán vinculadas a la propuesta.</p>
        <label className="block space-y-1 text-sm">Frase esperada en la respuesta
          <input className="block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2"
            value={expected} maxLength={160} onChange={e=>{setExpected(e.target.value);setReviewed(false);}}/>
        </label>
        <button className={button} disabled={busy || expected.trim().length<2 || reviewed} onClick={()=>void review()}>
          {reviewed?'Revisión guardada':'Confirmé la respuesta y la expectativa'}
        </button>
        {reviewed && !!regression?.checks.length && <div className="space-y-2 text-sm">
          <p>Las correcciones anteriores se vuelven a probar antes de aprobar. Las pruebas pendientes o fallidas bloquean la aprobación.</p>
          {regression.checks.map(c=><p key={c.prior_candidate_id}>
            {c.simulation_id ? <Link className="text-[var(--brand)]" to={'/ia/conocimientos/probar?prueba='+encodeURIComponent(c.simulation_id)}>
              Ver prueba relacionada · {c.status}
            </Link> : 'Prueba relacionada en espera'}
          </p>)}
          {regression.checks.some(c=>['failed','cancelled'].includes(c.status)) &&
            <button className={button} disabled={busy} onClick={()=>void review()}>Repetir pruebas relacionadas</button>}
        </div>}
      </div>}
      {simulation.result && <div className="flex flex-wrap gap-3 text-sm text-[var(--brand)]">
        <Link to="/ia/conocimientos/aprendido">Volver a Enseñanzas vigentes</Link>
        <Link to="/ia/conocimientos/ensenar">Volver a Enseñar</Link>
      </div>}
    </div>}
  </section>;
}
