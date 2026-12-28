import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { rpc } from '../../lib/omnichannel/api';

type Turn = { id: string; proposal: string | null; status: string };
type Assignment = { teaching_id: string; version_id: string; destination: string };
type Preview = { origin: string; key?: string; question?: string; answer?: string; state: string; count?: number };
const destinations = [
  ['atencion','Atención'], ['ventas','Ventas'], ['marketing','Marketing'],
  ['stock','Stock'], ['administracion','Administración'], ['interno','Uso interno'],
];
const states: Record<string,string> = {
  review:'Para revisar', duplicate:'Duplicada', conflict:'Respuestas contradictorias',
  omitted:'Datos incompletos o demasiado largos', already_imported:'Ya importada',
  kept_in_settings:'Se conserva en la configuración',
};

export default function LearnedTeachings() {
  const [turns,setTurns] = useState<Turn[]>([]);
  const [assignments,setAssignments] = useState<Assignment[]>([]);
  const [preview,setPreview] = useState<Preview[] | null>(null);
  const [selected,setSelected] = useState<string[]>([]);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [loading,setLoading] = useState(true);
  const [attentionMode,setAttentionMode] = useState('legacy');
  const refresh = useCallback(async () => {
    const [t,a,mode] = await Promise.all([
      rpc<Turn[]>('omni_training_manage',{p_action:'list'}),
      rpc<Assignment[]>('ai_teaching_assignment_manage',{p_action:'list'}),
      rpc<string>('ai_unified_attention_manage'),
    ]);
    setTurns(t.filter(x=>x.status==='approved')); setAssignments(a); setAttentionMode(mode);
  },[]);
  useEffect(() => {
    void refresh().catch(()=>setNotice('No se pudieron cargar las enseñanzas.')).finally(()=>setLoading(false));
  },[refresh]);
  async function changeAttention(enabled: boolean) {
    if (busy) return;
    setBusy(true); setNotice('');
    try {
      await rpc<string>('ai_unified_attention_manage',{p_enabled:enabled});
      await refresh();
      setNotice(enabled?'Atención unificada habilitada. Revisá la configuración de envíos por separado.':
        'Atención unificada pausada. Las sugerencias y respuestas automáticas quedaron deshabilitadas.');
    } catch (e) {
      setNotice(e instanceof Error?e.message:'No se pudo cambiar el modo de Atención.');
    } finally { setBusy(false); }
  }
  async function change(version: string, destination: string, active: boolean) {
    if (busy) return;
    setBusy(true); setNotice('');
    try {
      await rpc('ai_teaching_assignment_manage',{
        p_action:active?'revoke':'grant',p_version:version,p_destination:destination,p_expected:active?version:null,
      });
      await refresh();
    } catch (e) {
      setNotice(e instanceof Error?e.message:'No se pudo cambiar el permiso.');
      await refresh().catch(()=>undefined);
    } finally { setBusy(false); }
  }
  async function inspect() {
    setBusy(true); setNotice('');
    try { setPreview(await rpc<Preview[]>('ai_legacy_import_preview')); setSelected([]); }
    catch (e) { setNotice(e instanceof Error?e.message:'No se pudo revisar la configuración anterior.'); }
    finally { setBusy(false); }
  }
  async function importSelected() {
    if (!selected.length || busy) return;
    setBusy(true); setNotice('');
    try {
      const ids = await rpc<string[]>('ai_legacy_import_apply',{p_keys:selected});
      setPreview(await rpc<Preview[]>('ai_legacy_import_preview')); setSelected([]);
      setNotice(`Se prepararon ${ids.length} propuestas. Revisalas en Enseñar antes de aprobar.`);
    } catch (e) { setNotice(e instanceof Error?e.message:'No se pudieron importar las propuestas.'); }
    finally { setBusy(false); }
  }
  return <section className="space-y-4">
    <h2 className="text-lg font-bold">Lo aprendido</h2>
    <p className="text-sm text-[var(--ink-muted)]">Elegí dónde puede usarse cada enseñanza aprobada. Atención, la redacción de Marketing y los agentes internos consultan las enseñanzas de su área.</p>
    <section className="space-y-2 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">Atención unificada</h3>
      <p className="text-sm text-[var(--ink-muted)]">
        {attentionMode==='enabled'?'Habilitada. Se usan las fuentes autorizadas de cada versión.':
          attentionMode==='paused'?'Pausada. Las sugerencias y respuestas automáticas están deshabilitadas.':
            'Se usa el flujo anterior. Para usar las fuentes por versión, el Bridge debe admitir el protocolo unificado.'}
      </p>
      <p className="text-sm text-[var(--ink-muted)]">El cambio invalida respuestas pendientes. Al habilitar, los controles de envío se configuran por separado.</p>
      {!loading && (attentionMode==='enabled'
        ? <button className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm" disabled={busy}
            onClick={()=>void changeAttention(false)}>Pausar Atención</button>
        : <button className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm" disabled={busy}
            onClick={()=>void changeAttention(true)}>Habilitar Atención unificada</button>)}
    </section>
    {loading && <p role="status">Cargando enseñanzas…</p>}
    {!loading && !turns.length && <p>No hay enseñanzas aprobadas.</p>}
    {turns.map(t=><article key={t.id} className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <p className="whitespace-pre-wrap text-sm">{t.proposal}</p>
      <div className="flex flex-wrap gap-3">
        {destinations.map(([key,label])=>{
          const active=assignments.some(a=>a.version_id===t.id && a.destination===key);
          return <label key={key} className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" checked={active} disabled={busy} onChange={()=>void change(t.id,key,active)}/>{label}
          </label>;
        })}
      </div>
    </article>)}
    <section className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">Revisar preguntas anteriores</h3>
      <p className="text-sm text-[var(--ink-muted)]">La vista previa no modifica la configuración. Las preguntas elegidas se preparan para revisión y conservan su origen.</p>
      <button className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm" disabled={busy} onClick={()=>void inspect()}>
        {preview?'Actualizar vista previa':'Ver vista previa'}
      </button>
      {preview && <>
        {!preview.length && <p>No hay registros anteriores.</p>}
        {preview.map((p,i)=><div key={`${p.origin}-${p.key??p.state}-${i}`} className="space-y-1 border-t border-[var(--line)] py-2 text-sm">
          {p.origin==='faq' ? <>
            <label className="flex gap-2">
              <input type="checkbox" disabled={busy || p.state!=='review'} checked={!!p.key && selected.includes(p.key)}
                onChange={()=>p.key && setSelected(old=>old.includes(p.key!)?old.filter(k=>k!==p.key):[...old,p.key!])}/>
              <span>{p.question || 'Pregunta vacía'}</span>
            </label>
            <p className="text-[var(--ink-muted)]">{p.answer} · {states[p.state]??p.state}</p>
          </> : <p>{({teaching:'Enseñanzas',greeting:'Saludo',fallback:'Respuesta de respaldo'} as Record<string,string>)[p.origin]??p.origin} · {p.count} · {states[p.state]??p.state}</p>}
        </div>)}
        <button className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50"
          disabled={busy || !selected.length} onClick={()=>void importSelected()}>Preparar propuestas</button>
        <Link className="text-sm text-[var(--brand)]" to="/ia/conocimientos/ensenar">Abrir Enseñar</Link>
      </>}
    </section>
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </section>;
}
