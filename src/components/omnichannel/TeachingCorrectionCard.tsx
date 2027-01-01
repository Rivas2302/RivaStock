import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ManagedTeaching } from './TeachingManagementCard';

const button = 'rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';

export default function TeachingCorrectionCard({ teaching, busy, onAction }: {
  teaching: ManagedTeaching; busy: boolean;
  onAction: (name: string, args: Record<string,unknown>, message: string) => Promise<boolean>;
}) {
  const [editing,setEditing] = useState(false);
  const [text,setText] = useState('');
  const [expected,setExpected] = useState('');
  async function save() {
    if (await onAction('ai_training_proposal_edit',{
      p_id:teaching.id,p_expected:expected,p_proposal:text.trim(),
    },'Propuesta actualizada. Volvé a probarla antes de aprobar.')) setEditing(false);
  }
  return <article className="space-y-2 border-t border-[var(--line)] pt-3">
    <p className="whitespace-pre-wrap break-words text-sm">{teaching.proposal}</p>
    {editing ? <form className="space-y-2" onSubmit={e=>{e.preventDefault();void save();}}>
      <label className="block space-y-1 text-sm">Texto de la propuesta
        <textarea className="block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3"
          value={text} maxLength={1200} rows={4} onChange={e=>setText(e.target.value)}/>
      </label>
      <div className="flex gap-2">
        <button className={button} disabled={busy || text.trim().length<2 || text.trim()===expected}>Guardar</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setEditing(false)}>Cancelar</button>
      </div>
    </form> : <div className="flex flex-wrap items-center gap-2 text-sm">
      <Link className={button+' text-[var(--brand)]'} to={`/ia/conocimientos/probar?propuesta=${encodeURIComponent(teaching.id)}`}>Probar propuesta</Link>
      <button className={button} disabled={busy} onClick={()=>{setExpected(teaching.proposal??'');setText(teaching.proposal??'');setEditing(true);}}>Editar propuesta</button>
      <button className={button} disabled={busy}
        onClick={()=>void onAction('omni_training_manage',{p_action:'approve',p_id:teaching.id},'Corrección aprobada.')}>Aprobar</button>
      <button className={button} disabled={busy}
        onClick={()=>void onAction('omni_training_manage',{p_action:'reject',p_id:teaching.id},'Propuesta descartada.')}>Descartar</button>
    </div>}
  </article>;
}
