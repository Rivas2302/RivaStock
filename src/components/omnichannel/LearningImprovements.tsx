import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { rpc } from '../../lib/omnichannel/api';

const labels: Record<string, string> = {
  corregir: 'Respuestas para corregir', vencida: 'Información vencida',
  derivar: 'Debía derivar', no_responder: 'No debía responder',
};
const topics: Record<string,string> = {
  general:'General',producto:'Productos',entrega:'Entregas',pago:'Pagos',garantia:'Garantías',horario:'Horarios',
};
type Silenced = { reason:string; topic:string; cluster_id:string|null };
type Group = Silenced & { cluster_id:string; total: number; example_id: string };

export default function LearningImprovements() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [silenced,setSilenced]=useState<Silenced[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [pending,muted]=await Promise.all([
        rpc<Group[]>('ai_feedback_clusters_manage', { p_action:'list' }),
        rpc<Silenced[]>('ai_feedback_clusters_manage', { p_action:'silenced' }),
      ]);
      setGroups(pending);setSilenced(muted);
    }
    catch { setError('No se pudieron cargar las mejoras.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  async function act(action:string,reason:string,id?:string) {
    try {
      if(action==='legacy-unsilence') {
        await rpc('ai_suggestion_feedback_manage', {p_action:'unsilence',p_reason:reason});
      } else {
        await rpc('ai_feedback_clusters_manage', { p_action:action, p_id:id??null,p_reason:reason });
      }
      await refresh();
    } catch { setError('No se pudo actualizar el grupo.'); }
  }
  return <section className="space-y-3">
    <h2 className="text-lg font-bold">Mejoras</h2>
    <p className="text-sm text-[var(--ink-muted)]">Las valoraciones similares se agrupan por motivo y tema. Revisá un ejemplo antes de proponer una enseñanza.</p>
    {loading && <p role="status">Cargando mejoras…</p>}
    {error && <p role="alert">{error} <button onClick={() => void refresh()}>Reintentar</button></p>}
    {!loading && !error && !groups.length && <p>No hay valoraciones pendientes.</p>}
    {groups.map(group => <article key={group.cluster_id+group.reason} className="space-y-2 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">{labels[group.reason] ?? group.reason} · {topics[group.topic]} · {group.total}</h3>
      <div className="flex flex-wrap gap-3 text-sm">
        <Link to={`/ia/conocimientos/ensenar?sugerencia=${encodeURIComponent(group.example_id)}`} className="text-[var(--brand)]">Revisar ejemplo</Link>
        <button onClick={() => void act('dismiss',group.reason,group.example_id)}>Descartar ejemplo</button>
        <button onClick={() => void act('snooze',group.reason,group.example_id)}>Posponer 7 días</button>
        <button onClick={() => void act('silence',group.reason,group.example_id)}>Silenciar grupo</button>
      </div>
    </article>)}
    {silenced.map(group=><div key={(group.cluster_id??'legacy')+group.reason+group.topic} className="flex flex-wrap gap-3 text-sm">
      <span>Silenciado · {labels[group.reason]} · {topics[group.topic]}</span>
      <button onClick={()=>void (group.cluster_id
        ? act('unsilence',group.reason,group.cluster_id)
        : act('legacy-unsilence',group.reason+':'+group.topic))}>Reactivar</button>
    </div>)}
  </section>;
}
