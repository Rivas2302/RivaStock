import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { rpc } from '../../lib/omnichannel/api';

type Turn = { id:string; proposal:string|null; status:string };
type TestTurn = { question:string; answer:string; selected_ids:string[]; shown_ids:string[] };
type Simulation = { id:string; status:string; model:string; error_code:string|null;
  source_versions:Array<{teaching_id:string;version_id:string}>; candidate_id:string|null;
  result:{fixture:string;current:TestTurn[];candidate:TestTurn[]}|null };
type Regression = { simulation_id:string; expected:string; valid:boolean };
const example='Busco auriculares hasta $30.000\n¿Tenés más opciones?';
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';

export default function TeachingSimulator() {
  const [params,setParams]=useSearchParams();
  const id=params.get('prueba');
  const [candidate,setCandidate]=useState(params.get('propuesta')??'');
  const [questions,setQuestions]=useState(example);
  const [turns,setTurns]=useState<Turn[]>([]);
  const [simulation,setSimulation]=useState<Simulation|null>(null);
  const [expected,setExpected]=useState('');
  const [reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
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
    const timer=window.setInterval(refresh,5000);
    return ()=>{live=false;window.clearInterval(timer);};
  },[id]);
  useEffect(()=>{
    const candidateId=simulation?.candidate_id;
    if (!candidateId || simulation?.status!=='completed') {setReviewed(false); return;}
    let live=true;
    void rpc<Regression|null>('ai_teaching_regression_manage',{p_action:'get',p_candidate:candidateId})
      .then(r=>{if(live){setReviewed(!!r?.valid && r.simulation_id===simulation?.id);if(r?.valid)setExpected(r.expected);}})
      .catch(()=>{if(live)setError('No se pudo consultar la revisión de la prueba.');});
    return ()=>{live=false;};
  },[simulation?.id,simulation?.candidate_id,simulation?.status]);
  async function review() {
    if(!simulation?.candidate_id || !expected.trim())return;
    setBusy(true);setError('');
    try {
      await rpc('ai_teaching_regression_manage',{p_action:'review',p_candidate:simulation.candidate_id,
        p_simulation:simulation.id,p_expected:expected.trim()});
      setReviewed(true);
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
    <h2 className="text-lg font-bold">Probar enseñanza</h2>
    <p className="text-sm text-[var(--ink-muted)]">Compará dos conversaciones independientes con un catálogo sintético. No se envían mensajes ni se crean pedidos.</p>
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
    <button className={button} disabled={busy || !questions.trim()} onClick={()=>void start()}>Iniciar prueba</button>
    {error && <p role="alert">{error}</p>}
    {simulation && <div className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <p role="status">Estado · {({queued:'En espera',processing:'En curso',completed:'Completada',failed:'Falló',cancelled:'Cancelada'} as Record<string,string>)[simulation.status]} · {simulation.model}</p>
      {['queued','processing'].includes(simulation.status) && <button className={button} onClick={()=>void cancel()}>Cancelar</button>}
      {simulation.status==='failed' && <p>La prueba no se completó ({simulation.error_code}). Revisá el Bridge y las enseñanzas antes de reintentar.</p>}
      {simulation.result && <div className="grid gap-4 md:grid-cols-2">
        {(['current','candidate'] as const).map(side=><div key={side} className="space-y-3">
          <h3 className="font-semibold">{side==='current'?'Actual':'Con el cambio'}</h3>
          {simulation.result?.[side].map((t,i)=><article key={i} className="space-y-1 rounded-lg border border-[var(--line)] p-3 text-sm">
            <p><strong>Cliente</strong> · {t.question}</p><p className="whitespace-pre-wrap"><strong>Asistente</strong> · {t.answer}</p>
            <p className="text-[var(--ink-muted)]">Productos mencionados · {t.shown_ids.join(', ')||'Ninguno identificado'}</p>
            <p className="text-[var(--ink-muted)]">Productos consultados · {t.selected_ids.join(', ')||'Ninguno'}</p>
          </article>)}
        </div>)}
      </div>}
      {simulation.result && <details className="text-sm"><summary>Versiones vigentes usadas</summary>
        {simulation.source_versions.map(v=><p key={v.version_id}>{v.version_id}</p>)}
      </details>}
      {simulation.status==='completed' && simulation.candidate_id && <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
        <h3 className="font-semibold">Revisar la corrección</h3>
        <p className="text-sm">Después de comparar ambas respuestas, indicá una frase que deba aparecer con el cambio. La prueba y sus versiones quedarán vinculadas a la propuesta.</p>
        <label className="block space-y-1 text-sm">Frase esperada en la respuesta
          <input className="block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2"
            value={expected} maxLength={160} onChange={e=>{setExpected(e.target.value);setReviewed(false);}}/>
        </label>
        <button className={button} disabled={busy || expected.trim().length<2 || reviewed} onClick={()=>void review()}>
          {reviewed?'Revisión guardada':'Confirmé la respuesta y la expectativa'}
        </button>
      </div>}
      {simulation.result && <Link className="text-sm text-[var(--brand)]" to="/ia/conocimientos/ensenar">Volver a Enseñar</Link>}
    </div>}
  </section>;
}
