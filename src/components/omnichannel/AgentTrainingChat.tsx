import { Suspense, useEffect, useRef, useState } from 'react';
import { Bot, Check, Pencil, Send, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import { rpc } from '../../lib/omnichannel/api';
import { submitTrainingImage } from '../../lib/teachingImage';

const TeachingInputTools = lazyWithRetry('src/components/omnichannel/TeachingInputTools.tsx', () => import('./TeachingInputTools'));

type Turn = {
  id: string; instruction: string; reply: string | null; proposal: string | null;
  status: 'queued' | 'processing' | 'proposed' | 'answered' | 'approved' | 'rejected' | 'failed' | 'superseded';
  replaces_id: string | null;
  parent_turn_id?:string|null;
  image_attached?:boolean;
  expires_at?:string|null;
};
type Draft = { text:string; replace_id:string|null; revision:number };
const draftKey=(text:string,replace:string|null)=>JSON.stringify([text,replace]);
const field = 'w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface-raised)] px-3 py-2 text-sm text-[var(--ink)]';
const button = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-[var(--line-strong)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const pending = (t: Turn) => t.status === 'queued' || t.status === 'processing';

export default function AgentTrainingChat({ initialMessage = '', sourceSuggestionId }: { initialMessage?: string; sourceSuggestionId?: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [expiryDrafts, setExpiryDrafts] = useState<Record<string,string>>({});
  const [expiryRefresh, setExpiryRefresh] = useState(0);
  const [message, setMessage] = useState(initialMessage);
  const [image,setImage]=useState<File|null>(null);
  const [imagePreview,setImagePreview]=useState('');
  useEffect(()=>{
    if(!image){setImagePreview('');return;}
    const url=URL.createObjectURL(image);
    setImagePreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[image]);
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; expected: string; text: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState('');
  const logRef=useRef<HTMLDivElement>(null);
  const followLatest=useRef(true);
  useEffect(()=>{
    if(followLatest.current&&logRef.current)logRef.current.scrollTop=logRef.current.scrollHeight;
  },[turns]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const savedDraft = useRef('');
  const [draftRevision,setDraftRevision] = useState<number|null>(null);
  const [draftConflict,setDraftConflict] = useState(false);
  const [draftLoaded,setDraftLoaded] = useState(false);
  const [offerInitial,setOfferInitial] = useState(false);
  const savingDraft = useRef(false);
  const pendingDraft = useRef<Promise<Draft>|null>(null);
  const latestDraft = useRef<{text:string;replace:string|null;revision:number|null;conflict:boolean}>(
    {text:message,replace:replaceId,revision:null,conflict:false});
  latestDraft.current={text:message,replace:replaceId,revision:draftRevision,conflict:draftConflict};
  const waiting = turns.some(pending);
  useEffect(()=>{
    let live=true;
    void rpc<Draft>('ai_training_draft_manage',{p_source:sourceSuggestionId??null}).then(d=>{
      if(!live)return;
      const text=d.text||initialMessage;
      savedDraft.current=draftKey(d.text,d.replace_id);
      setOfferInitial(Boolean(initialMessage&&d.text&&d.text!==initialMessage));
      setMessage(text);setReplaceId(d.replace_id);setDraftRevision(d.revision);setDraftLoaded(true);
    }).catch(()=>{if(live){setDraftLoaded(true);setDraftConflict(true);setNotice('No se pudo recuperar el borrador guardado.');}});
    return ()=>{live=false;};
  },[initialMessage,sourceSuggestionId]);
  useEffect(()=>{
    const snapshot=draftKey(message,replaceId);
    if(draftRevision===null || draftConflict || savingDraft.current || savedDraft.current===snapshot)return;
    const timer=window.setTimeout(()=>{
      savingDraft.current=true;
      const request=rpc<Draft>('ai_training_draft_manage',{p_source:sourceSuggestionId??null,p_text:message,
        p_replace:replaceId,p_revision:draftRevision});
      pendingDraft.current=request;
      void request.then(d=>{
        savedDraft.current=snapshot;setDraftRevision(d.revision);
      }).catch(()=>{setDraftConflict(true);setNotice('No se pudo guardar el borrador. Revisá la conexión o el cambio en otro dispositivo.');})
        .finally(()=>{savingDraft.current=false;pendingDraft.current=null;});
    },600);
    return ()=>window.clearTimeout(timer);
  },[message,replaceId,draftRevision,draftConflict,sourceSuggestionId]);
  useEffect(()=>()=> {
    const latest=latestDraft.current;
    if(latest.revision===null || latest.conflict || savedDraft.current===draftKey(latest.text,latest.replace))return;
    const previous=pendingDraft.current;
    void (async()=>{
      const revision=previous?(await previous).revision:latest.revision;
      if(savedDraft.current===draftKey(latest.text,latest.replace))return;
      await rpc('ai_training_draft_manage',{p_source:sourceSuggestionId??null,p_text:latest.text,
        p_replace:latest.replace,p_revision:revision});
    })().catch(()=>undefined);
  },[sourceSuggestionId]);
  async function retryDraft() {
    try {
      const d=await rpc<Draft>('ai_training_draft_manage',{p_source:sourceSuggestionId??null});
      savedDraft.current='';
      setDraftRevision(d.revision);setDraftConflict(false);setNotice('');
    } catch {setNotice('No se pudo recuperar el borrador.');}
  }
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
  useEffect(() => {
    if (busy) return;
    const deadlines = turns.filter(t => t.status === 'approved' && t.expires_at)
      .map(t => Date.parse(t.expires_at!)).filter(Number.isFinite);
    if (!deadlines.length) return;
    const remaining = Math.min(...deadlines) - Date.now();
    let live = true;
    const timer = window.setTimeout(() => {
      void rpc<Turn[]>('omni_training_manage', { p_action: 'list' }).then(rows => {
        if (live) setTurns(rows);
      }).catch(() => {
        // Retry after a transient failure without repeatedly polling an expired rule.
        if (live) setNotice('No se pudo actualizar el vencimiento de las enseñanzas.');
      }).finally(() => {
        if (live) setExpiryRefresh(n => n + 1);
      });
    }, Math.min(2147483647, remaining > 0 ? remaining + 50 : 30000));
    return () => { live = false; window.clearTimeout(timer); };
  }, [turns, busy, expiryRefresh]);
  async function act(action: string, id: string | null = null) {
    if (busy) return;
    setBusy(true); setNotice('');
    try {
      const expiry = action === 'approve' && id ? expiryDrafts[id] : '';
      const expiryTime = expiry ? new Date(expiry) : null;
      if (expiryTime && (!Number.isFinite(expiryTime.getTime()) || expiryTime.getTime() <= Date.now())) {
        throw new Error('El vencimiento debe ser una fecha y hora futura.');
      }
      const rows = expiryTime && id
        ? await rpc<Turn[]>('ai_teaching_approve_until', { p_id: id, p_expires_at: expiryTime.toISOString() })
        : action === 'submit' && image
        ? await submitTrainingImage<Turn[]>(image, message.trim().length>=2 ? message.trim() : 'Analizá esta imagen y explicame qué corregirías.', replaceId, sourceSuggestionId??null)
        : action === 'submit' && sourceSuggestionId && !replaceId
        ? await rpc<Turn[]>('ai_training_submit_from_suggestion', { p_suggestion: sourceSuggestionId, p_text: message.trim() })
        : await rpc<Turn[]>('omni_training_manage', {
          p_action: action, p_text: action === 'submit' ? message.trim() : null,
          p_id: action === 'submit' ? replaceId : id,
        });
      if(action==='submit')followLatest.current=true;
      setTurns(rows);
      if (action === 'approve' && id) setExpiryDrafts(current => {
        const next = { ...current }; delete next[id]; return next;
      });
      if (action === 'submit') { setMessage(''); setReplaceId(null); setImage(null); }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo guardar el cambio.');
    } finally { setBusy(false); }
  }
  async function saveProposal() {
    if (!editing || busy || editing.text.trim().length < 2) return;
    setBusy(true); setNotice('');
    try {
      await rpc('ai_training_proposal_edit', {
        p_id: editing.id, p_expected: editing.expected, p_proposal: editing.text.trim(),
      });
      const rows = await rpc<Turn[]>('omni_training_manage', { p_action: 'list' });
      setTurns(rows); setEditing(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo editar la propuesta.');
    } finally { setBusy(false); }
  }
  function correct(t: Turn) {
    setReplaceId(t.id);
    setMessage('Quiero corregir esta enseñanza: ' + (t.proposal ?? ''));
    inputRef.current?.focus();
  }
  return <section className="mx-auto max-w-5xl overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]" aria-labelledby="training-chat-title">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-4 sm:px-6">
      <div className="flex items-center gap-3"><span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><Bot size={23}/></span><div><h2 id="training-chat-title" className="font-bold">Entrenar atención al cliente</h2><p className="text-xs text-[var(--ink-muted)]">Conversá con el asistente y aprobá las correcciones.</p></div></div>
      <Link to="/ia/conocimientos/aprendido" className={button}>{loaded?`${turns.filter(t=>t.status==='approved').length} enseñanzas activas`:'Ver enseñanzas'}</Link>
    </header>
    <div ref={logRef} onScroll={e=>{const el=e.currentTarget;followLatest.current=el.scrollHeight-el.scrollTop-el.clientHeight<120;}} className="min-h-52 max-h-[min(60dvh,44rem)] space-y-5 overflow-y-auto px-4 py-5 sm:px-6" role="log" aria-label="Conversación de entrenamiento">
      {!loaded&&<p role="status" className="text-sm text-[var(--ink-muted)]">Cargando conversación…</p>}
      {loaded&&!turns.length&&<div className="mx-auto max-w-md py-8 text-center"><Bot size={36} className="mx-auto mb-3 text-[var(--brand)]"/><h3 className="font-bold">¿Qué querés enseñarle a la IA?</h3><p className="mt-2 text-sm text-[var(--ink-muted)]">Contame cómo atendés o qué respuesta querés corregir.</p><button className={button+' mt-4'} onClick={()=>{setMessage('Cuando un cliente pregunta por envío, primero consultale de qué localidad es.');inputRef.current?.focus();}}>Ejemplo de envío</button></div>}
      {turns.map(t => <div key={t.id} className="space-y-2">
        {!t.parent_turn_id && <div className="ml-auto max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-[var(--brand-soft)] px-4 py-3 text-sm text-[var(--ink)]"><span className="mb-1 block text-xs font-semibold">Vos</span>{t.image_attached&&<span className="mb-1 block text-xs text-[var(--ink-muted)]">Imagen adjunta</span>}{t.instruction}</div>}
        <div className="max-w-[95%] space-y-3 text-sm sm:max-w-[88%]">
          <span className="block text-xs font-semibold">Asistente</span>
          {t.reply && <p className="whitespace-pre-wrap">{t.reply}</p>}
          {pending(t) && <p role="status" className="text-[var(--ink-muted)]">Luna está preparando una respuesta…</p>}
          {t.status === 'failed' && <p>No se pudo preparar la respuesta. Podés volver a enviar la enseñanza.</p>}
          {t.proposal && <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-muted)] p-3"><p className="mb-1 text-xs font-semibold text-[var(--ink-muted)]">{t.status==='approved'?'Enseñanza guardada':'Enseñanza propuesta'}</p>{t.proposal.trim()===t.instruction.trim()&&t.status==='approved'?<p>Guardé tu instrucción tal como la escribiste.</p>:<p className="whitespace-pre-wrap">{t.proposal}</p>}</div>}
          {editing?.id === t.id && <div className="space-y-2">
            <textarea className={field} aria-label="Editar propuesta" maxLength={1200} rows={4}
              value={editing.text} onChange={e => setEditing({ ...editing, text: e.target.value })}/>
            <div className="flex flex-wrap gap-2">
              <button className={button} disabled={busy || editing.text.trim().length < 2} onClick={() => void saveProposal()}>Guardar propuesta</button>
              <button className={button} disabled={busy} onClick={() => setEditing(null)}>Cancelar</button>
            </div>
          </div>}
          {t.status === 'proposed' && <div className="space-y-2">
            <label className="block text-xs text-[var(--ink-muted)]">Vencimiento opcional, hora de este dispositivo
              <input type="datetime-local" className={field} value={expiryDrafts[t.id] ?? ''}
                onChange={e => setExpiryDrafts(current => ({ ...current, [t.id]: e.target.value }))}/>
            </label>
            <div className="flex flex-wrap gap-2">
            <Link className={button} to={`/ia/conocimientos/probar?propuesta=${encodeURIComponent(t.id)}`}>Probar</Link>
            <button className={button} disabled={busy || !!editing} onClick={() => void act('approve',t.id)}><Check size={15}/> Aprobar</button>
            <button className={button} disabled={busy || !!editing || !t.proposal} onClick={() => t.proposal && setEditing({ id: t.id, expected: t.proposal, text: t.proposal })}><Pencil size={14}/> Editar</button>
            <button className={button} disabled={busy || !!editing} onClick={() => void act('reject',t.id)}>Descartar</button>
            </div>
          </div>}
          {t.status === 'approved' && <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold">Activa{t.expires_at ? ' · vence el ' + new Date(t.expires_at).toLocaleString('es-AR') : ''}</span>
            <button className={button} disabled={busy || waiting} onClick={() => correct(t)}><Pencil size={14}/> Corregir</button>
            <button className={button} disabled={busy} onClick={() => void act('archive',t.id)}><Trash2 size={14}/> Desactivar</button>
          </div>}
          {t.status === 'superseded' && <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-[var(--ink-muted)]">{t.expires_at && Date.parse(t.expires_at) <= Date.now() ? 'Enseñanza vencida' : 'Enseñanza desactivada o reemplazada'}</span>
            <button className={button} disabled={busy || waiting || !!editing || !t.proposal} onClick={() => void act('restore',t.id)}>Restaurar como propuesta</button>
          </div>}
          {t.status === 'rejected' && <span className="text-xs text-[var(--ink-muted)]">Descartada</span>}
        </div>
      </div>)}
    </div>
    {replaceId && <div className="flex items-center gap-2 px-4 py-2 text-sm"><span>Corrigiendo una enseñanza activa.</span>
      <button className={button} onClick={() => { setReplaceId(null); setMessage(''); }}>Cancelar</button></div>}
    <form className="space-y-2 border-t border-[var(--line)] bg-[var(--surface-muted)] p-3 sm:p-4" onSubmit={e => { e.preventDefault(); if ((message.trim().length >= 2 || image) && loaded && !waiting && !busy) void act('submit'); }}>
      {offerInitial&&<button type="button" className={button} onClick={()=>{
        const combined=[message,initialMessage].filter(Boolean).join('\n');
        if(combined.length>1200){setNotice('Acortá el borrador existente antes de incorporar la corrección.');return;}
        setMessage(combined);setOfferInitial(false);setNotice('');
      }}>Incorporar corrección de este chat</button>}
      <textarea ref={inputRef} className={field} rows={3} maxLength={1200} disabled={!draftLoaded} value={message} onChange={e => setMessage(e.target.value)}
        placeholder="Explicá qué debería saber, cómo responder o qué hizo mal…" aria-label="Mensaje de entrenamiento"/>
      {image && <div className="flex items-center gap-3 rounded-lg border border-[var(--line)] p-2">
        {imagePreview && <img src={imagePreview} alt="Captura adjunta" className="max-h-28 max-w-40 rounded object-contain"/>}
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{image.name||'Captura'}</p><p className="text-xs text-[var(--ink-muted)]">Análisis visual directo · sin OCR</p></div>
        <button type="button" aria-label="Quitar imagen" className={button} disabled={busy} onClick={()=>setImage(null)}><Trash2 size={15}/></button>
      </div>}
      <Suspense fallback={null}><TeachingInputTools onImage={setImage} disabled={busy||waiting} onApply={text=>{
        const combined=[message.trim(),text].filter(Boolean).join('\n');
        if(combined.length>1200)return false;
        setMessage(combined);return true;
      }}/></Suspense>
      <button className={button+' bg-[var(--action-bg)] text-[var(--action-ink)]'} disabled={!loaded || busy || waiting || (message.trim().length < 2 && !image)}><Send size={15}/> {waiting?'Esperando respuesta…':'Enviar al asistente'}</button>
    </form>
    {draftConflict && <button className={button} onClick={()=>void retryDraft()}>Reintentar con mi borrador</button>}
    {notice && <p role="status" className="px-4 pb-3 text-sm text-[var(--ink-muted)]">{notice}</p>}
  </section>;
}
