import { useId, useState } from 'react';
import { Pencil, Settings2, Trash2 } from 'lucide-react';

export const teachingDestinations = [
  ['atencion','Atención'], ['ventas','Ventas'], ['marketing','Marketing'],
  ['stock','Stock'], ['administracion','Administración'], ['interno','Uso interno'],
] as const;

export type ManagedTeaching = {
  id: string; proposal: string | null; status: string;
  expires_at?: string | null; replaces_id?: string | null;
};

const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const field = 'w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)]';

function localDateTime(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0,16);
}

export default function TeachingManagementCard({ teaching, activeDestinations, busy, onDestination, onDraft, onDirect, onExpiry, onRemove }: {
  teaching: ManagedTeaching; activeDestinations: string[]; busy: boolean;
  onDestination: (key: string, active: boolean) => void;
  onDraft: (expected: string, content: string) => Promise<boolean>;
  onDirect: (expected: string, content: string) => Promise<boolean>;
  onExpiry: (expected: string | null, expiry: string | null) => Promise<boolean>;
  onRemove: () => Promise<boolean>;
}) {
  const id = useId();
  const [panel, setPanel] = useState<'edit'|'settings'|'remove'|null>(null);
  const [content, setContent] = useState('');
  const [expected, setExpected] = useState('');
  const [expiry, setExpiry] = useState('');
  const [expectedExpiry, setExpectedExpiry] = useState<string | null>(null);
  const [initialDate, setInitialDate] = useState('');
  const [dateError, setDateError] = useState('');

  function open(next: 'edit'|'settings'|'remove') {
    setPanel(panel === next ? null : next);
    if (next === 'edit') {
      setExpected(teaching.proposal ?? '');
      setContent(teaching.proposal ?? '');
    }
    if (next === 'settings') {
      const date = localDateTime(teaching.expires_at);
      setExpiry(date); setInitialDate(date);
      setExpectedExpiry(teaching.expires_at ?? null); setDateError('');
    }
  }

  async function saveExpiry() {
    const date = expiry ? new Date(expiry) : null;
    if (date && (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())) {
      setDateError('Elegí una fecha y hora futuras.'); return;
    }
    // Preserve the original precision when the date was left unchanged.
    const value = expiry === initialDate ? expectedExpiry : date?.toISOString() ?? null;
    if (await onExpiry(expectedExpiry, value)) setPanel(null);
  }

  return <article className="space-y-3 rounded-xl border border-[var(--line)] p-4">
    <p className="whitespace-pre-wrap break-words text-sm">{teaching.proposal}</p>
    <div className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Áreas de uso">
      {teachingDestinations.map(([key,label]) => {
        const active = activeDestinations.includes(key);
        return <label key={key} className="inline-flex items-center gap-2 text-sm">
          <input type="checkbox" checked={active} disabled={busy} onChange={() => onDestination(key, active)}/>{label}
        </label>;
      })}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={busy} aria-expanded={panel==='edit'} onClick={()=>open('edit')}><Pencil size={15}/>Editar</button>
      <button type="button" className={button} disabled={busy} aria-expanded={panel==='settings'} onClick={()=>open('settings')}><Settings2 size={15}/>Configurar</button>
      <button type="button" className={button+' text-red-500'} disabled={busy} aria-expanded={panel==='remove'} onClick={()=>open('remove')}><Trash2 size={15}/>Eliminar de vigentes</button>
      {teaching.expires_at && <span className="text-xs text-[var(--ink-muted)]">Vence el {new Date(teaching.expires_at).toLocaleString('es-AR')}</span>}
    </div>
    {panel==='edit' && <form className="space-y-2 rounded-lg bg-[var(--surface-muted)] p-3" onSubmit={e=>{
      e.preventDefault();
      void onDraft(expected, content.trim()).then(ok=>{if(ok)setPanel(null);});
    }}>
      <label htmlFor={id+'-content'} className="text-sm font-semibold">Texto de la enseñanza</label>
      <textarea id={id+'-content'} className={field} rows={5} maxLength={1200} value={content} onChange={e=>setContent(e.target.value)}/>
      <p className="text-xs text-[var(--ink-muted)]">Podés aplicar el cambio directamente o guardarlo como propuesta para probarlo antes.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || content.trim().length<2 || content.trim()===expected}
          onClick={()=>void onDirect(expected,content.trim()).then(ok=>{if(ok)setPanel(null);})}>Aplicar cambio</button>
        <button className={button} disabled={busy || content.trim().length<2 || content.trim()===expected}>Guardar propuesta</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setPanel(null)}>Cancelar</button>
      </div>
    </form>}
    {panel==='settings' && <form className="space-y-2 rounded-lg bg-[var(--surface-muted)] p-3" onSubmit={e=>{e.preventDefault();void saveExpiry();}}>
      <label htmlFor={id+'-expiry'} className="text-sm font-semibold">Vencimiento (hora de este dispositivo)</label>
      <input id={id+'-expiry'} type="datetime-local" className={field} value={expiry} onChange={e=>{setExpiry(e.target.value);setDateError('');}}/>
      <p className="text-xs text-[var(--ink-muted)]">Dejalo vacío para mantener la enseñanza sin fecha de vencimiento. Las áreas se configuran arriba.</p>
      {dateError && <p role="alert" className="text-sm text-red-500">{dateError}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || expiry===initialDate}>Guardar configuración</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setPanel(null)}>Cancelar</button>
      </div>
    </form>}
    {panel==='remove' && <div role="alertdialog" aria-labelledby={id+'-remove'} className="space-y-2 rounded-lg border border-red-500/50 p-3">
      <p id={id+'-remove'} className="text-sm font-semibold">¿Eliminar esta enseñanza de las vigentes?</p>
      <p className="text-xs text-[var(--ink-muted)]">La IA dejará de usarla. Se conserva el historial para poder restaurarla.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button+' text-red-500'} disabled={busy} onClick={()=>void onRemove()}>Confirmar eliminación</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setPanel(null)}>Cancelar</button>
      </div>
    </div>}
  </article>;
}
