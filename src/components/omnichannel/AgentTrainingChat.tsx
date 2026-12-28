import { useEffect, useRef, useState } from 'react';
import { Check, MessageCircle, Pencil, Send, Trash2 } from 'lucide-react';
import { rpc } from '../../lib/omnichannel/api';

type Turn = {
  id: string; instruction: string; reply: string | null; proposal: string | null;
  status: 'queued' | 'processing' | 'proposed' | 'answered' | 'approved' | 'rejected' | 'failed' | 'superseded';
  replaces_id: string | null;
};
const field = 'w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface-raised)] px-3 py-2 text-sm text-[var(--ink)]';
const button = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-[var(--line-strong)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const pending = (t: Turn) => t.status === 'queued' || t.status === 'processing';

export default function AgentTrainingChat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [message, setMessage] = useState('');
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const waiting = turns.some(pending);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const rows = await rpc<Turn[]>('omni_training_manage', { p_action: 'list' });
        if (live) { setTurns(rows); setLoaded(true); }
      } catch {
        if (live) { setNotice('No se pudo cargar el chat de entrenamiento.'); setLoaded(false); }
      }
    };
    void load();
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const timer = window.setInterval(() => {
      void rpc<Turn[]>('omni_training_manage', { p_action: 'list' }).then(rows => {
        if (live) { setTurns(rows); setNotice(''); }
      }).catch(() => { if (live) setNotice('No se pudo actualizar el chat. Se volverá a intentar.'); });
    }, 3000);
    return () => { live = false; window.clearInterval(timer); };
  }, [waiting]);
  async function act(action: string, id: string | null = null) {
    if (busy) return;
    setBusy(true); setNotice('');
    try {
      const rows = await rpc<Turn[]>('omni_training_manage', {
        p_action: action, p_text: action === 'submit' ? message.trim() : null,
        p_id: action === 'submit' ? replaceId : id,
      });
      setTurns(rows);
      if (action === 'submit') { setMessage(''); setReplaceId(null); }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo guardar el cambio.');
    } finally { setBusy(false); }
  }
  function correct(t: Turn) {
    setReplaceId(t.id);
    setMessage('Quiero corregir esta enseñanza: ' + (t.proposal ?? ''));
    inputRef.current?.focus();
  }
  return <section className="space-y-3 rounded-xl border border-[var(--line)] p-3 sm:p-4" aria-labelledby="training-chat-title">
    <div className="flex items-center gap-2"><MessageCircle size={19}/><h4 id="training-chat-title" className="font-semibold">Entrenar por chat</h4></div>
    <p className="text-sm text-[var(--ink-muted)]">Explicale cómo atendés, corregí una enseñanza o pedile ejemplos. Revisá cada propuesta antes de activarla para tus clientes.</p>
    <div className="max-h-96 space-y-3 overflow-y-auto rounded-lg bg-[var(--surface-muted)] p-3" role="log" aria-label="Conversación de entrenamiento">
      {!turns.length && <p className="text-sm text-[var(--ink-muted)]">Por ejemplo, «Cuando alguien elige un producto, preguntale si quiere retirarlo o recibirlo».</p>}
      {turns.map(t => <div key={t.id} className="space-y-2">
        <div className="ml-auto max-w-[90%] whitespace-pre-wrap rounded-xl bg-[var(--brand-soft)] p-3 text-sm text-[var(--ink)]"><span className="mb-1 block text-xs font-semibold">Vos</span>{t.instruction}</div>
        <div className="max-w-[95%] space-y-2 rounded-xl bg-[var(--surface)] p-3 text-sm">
          <span className="block text-xs font-semibold">Asistente</span>
          {t.reply && <p className="whitespace-pre-wrap">{t.reply}</p>}
          {pending(t) && <p role="status" className="text-[var(--ink-muted)]">Luna está preparando una respuesta…</p>}
          {t.status === 'failed' && <p>No se pudo preparar la respuesta. Podés volver a enviar la enseñanza.</p>}
          {t.proposal && <p className="whitespace-pre-wrap"><strong>Enseñanza propuesta</strong><br/>{t.proposal}</p>}
          {t.status === 'proposed' && <div className="flex flex-wrap gap-2">
            <button className={button} disabled={busy} onClick={() => void act('approve',t.id)}><Check size={15}/> Aprobar</button>
            <button className={button} disabled={busy} onClick={() => void act('reject',t.id)}>Descartar</button>
          </div>}
          {t.status === 'approved' && <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold">Activa</span>
            <button className={button} disabled={busy || waiting} onClick={() => correct(t)}><Pencil size={14}/> Corregir</button>
            <button className={button} disabled={busy} onClick={() => void act('archive',t.id)}><Trash2 size={14}/> Desactivar</button>
          </div>}
          {t.status === 'superseded' && <span className="text-xs text-[var(--ink-muted)]">Enseñanza desactivada o reemplazada</span>}
          {t.status === 'rejected' && <span className="text-xs text-[var(--ink-muted)]">Descartada</span>}
        </div>
      </div>)}
    </div>
    {replaceId && <div className="flex items-center gap-2 text-sm"><span>Corrigiendo una enseñanza activa.</span>
      <button className={button} onClick={() => { setReplaceId(null); setMessage(''); }}>Cancelar</button></div>}
    <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (message.trim().length >= 2 && loaded && !waiting) void act('submit'); }}>
      <textarea ref={inputRef} className={field} rows={3} maxLength={1200} value={message} onChange={e => setMessage(e.target.value)}
        placeholder="Escribí una enseñanza o preguntale cómo respondería…" aria-label="Mensaje de entrenamiento"/>
      <button className={button} disabled={!loaded || busy || waiting || message.trim().length < 2}><Send size={15}/> Enviar al asistente</button>
    </form>
    {notice && <p role="status" className="text-sm text-[var(--ink-muted)]">{notice}</p>}
  </section>;
}
