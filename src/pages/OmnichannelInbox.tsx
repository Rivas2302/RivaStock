import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { supabase } from '../lib/supabase';
import CrmProposal from '../components/omnichannel/CrmProposal';
import {
  channelAction, channelNames, loadImage, operate, rpc,
  type Channel, type Conversation, type Message, type Outbox, type Suggestion,
} from '../lib/omnichannel/api';

const btn = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold dark:border-slate-600 disabled:opacity-50';
const field = 'w-full min-w-0 rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-600';
const card = 'rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900';
type Note = { id: string; body: string; created_at: string };
type Operator = { uid: string; label: string };
const labels: Record<string,string> = { received:'Recibido', sent:'Enviado', delivered:'Entregado', read:'Leído', failed:'Falló', deleted:'Eliminado' };
const time = (value: string) => new Date(value).toLocaleString('es-AR',{ dateStyle:'short',timeStyle:'short' });

function MessageImage({ messageId, index }: { messageId: string; index: number }) {
  const [url,setUrl] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const current = useRef('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => {
    mounted.current = false; if (current.current) URL.revokeObjectURL(current.current);
  }; },[]);
  if (url) return <img src={url} alt="Imagen recibida" className="mt-2 max-h-64 max-w-full rounded-lg object-contain" />;
  return <div className="mt-2"><button className={btn} disabled={busy} onClick={async () => {
    setBusy(true);
    try {
      const next = await loadImage(messageId,index);
      if (!mounted.current) { URL.revokeObjectURL(next); return; }
      current.current = next; setUrl(next);
    } catch { setError('Imagen no disponible.'); } finally { if (mounted.current) setBusy(false); }
  }}>Ver imagen</button>{error && <span className="ml-2 text-xs text-rose-600">{error}</span>}</div>;
}

export default function OmnichannelInbox() {
  const { permissions, isOwner } = useAuth();
  const canWrite = isOwner || permissions.pedidos?.write === true;
  const [channel,setChannel] = useState<Channel | ''>('');
  const [control,setControl] = useState<'' | 'human' | 'suggest' | 'unread'>('');
  const [search,setSearch] = useState('');
  const [query,setQuery] = useState('');
  const [offset,setOffset] = useState(0);
  const [items,setItems] = useState<Conversation[]>([]);
  const [more,setMore] = useState(false);
  const [selected,setSelected] = useState<string | null>(null);
  const [messages,setMessages] = useState<Message[]>([]);
  const [older,setOlder] = useState(false);
  const [page,setPage] = useState(0);
  const [notes,setNotes] = useState<Note[]>([]);
  const [suggestion,setSuggestion] = useState<Suggestion | null>(null);
  const [outbox,setOutbox] = useState<Outbox[]>([]);
  const [candidate,setCandidate] = useState<{outboxId:string;id:string;createdAt:string;message:string} | null>(null);
  const [operators,setOperators] = useState<Operator[]>([]);
  const [draft,setDraft] = useState('');
  const [note,setNote] = useState('');
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  const [loading,setLoading] = useState(true);
  const requestKey = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;
  const listSeq = useRef(0), detailSeq = useRef(0);
  const current = items.find(c => c.id === selected);
  const refreshList = useCallback(async () => {
    const seq = ++listSeq.current;
    const rows = await rpc<Conversation[]>('omni_conversation_list',{
      p_channel:channel || null,p_control:control || null,p_query:query,p_offset:offset,
    });
    if (seq !== listSeq.current) return;
    setItems(rows.slice(0,50)); setMore(rows.length > 50); setLoading(false);
  },[channel,control,query,offset]);
  const refreshDetail = useCallback(async () => {
    if (!selected) return;
    const seq = ++detailSeq.current;
    const [m,n,s,o] = await Promise.all([
      supabase.from('omni_messages').select('id,direction,body,status,occurred_at,attachments').eq('conversation_id',selected)
        .order('occurred_at',{ascending:false}).order('id',{ascending:false}).range(page*50,page*50+50),
      supabase.from('omni_notes').select('id,body,created_at').eq('conversation_id',selected).order('created_at',{ascending:false}).limit(30),
      supabase.from('omni_suggestions').select('id,version,status,answer,sources').eq('conversation_id',selected)
        .order('created_at',{ascending:false}).limit(1).maybeSingle(),
      supabase.from('omni_outbox').select('id,status,body,available_at,error_code').eq('conversation_id',selected)
        .order('created_at',{ascending:false}).limit(10),
    ]);
    if (m.error || n.error || s.error || o.error) throw new Error('No se pudo cargar la conversación.');
    if (seq !== detailSeq.current || selectedRef.current !== selected) return;
    const rows = (m.data ?? []) as Message[];
    setMessages(rows.slice(0,50).reverse()); setOlder(rows.length > 50); setNotes((n.data ?? []) as Note[]);
    setSuggestion(s.data as Suggestion | null); setOutbox((o.data ?? []) as Outbox[]);
  },[selected,page]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) {
      void refreshList().catch(e => { setNotice(e.message); setLoading(false); });
      void refreshDetail().catch(e => setNotice(e.message));
    }};
    refresh();
    const timer = window.setInterval(refresh,20000);
    document.addEventListener('visibilitychange',refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange',refresh); };
  },[refreshList,refreshDetail]);
  useEffect(() => { void rpc<Operator[]>('omni_operators').then(setOperators).catch(() => undefined); },[]);
  async function act(fn: () => Promise<void>) {
    setBusy(true); setNotice('');
    try { await fn(); await Promise.all([refreshList(),refreshDetail()]); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'No se pudo completar la operación.'); }
    finally { setBusy(false); }
  }
  function open(id: string) {
    setSelected(id); setPage(0); setDraft(''); setNote(''); setSuggestion(null); setMessages([]); setNotes([]); setOutbox([]); setCandidate(null);
    requestKey.current = null;
    if (canWrite) void operate('read',id).then(refreshList).catch(e => setNotice(e.message));
  }
  function send() {
    if (!selected || !draft.trim() || !window.confirm('¿Enviar esta respuesta al cliente?')) return;
    const id = selected, body = draft.trim();
    requestKey.current ??= crypto.randomUUID();
    const key = requestKey.current;
    void act(async () => {
      const result = await operate('send',id,{body,request_key:key});
      if (!result.outbox_id) throw new Error('No se pudo registrar la salida.');
      requestKey.current = null; setDraft('');
      await channelAction('dispatch',{id:result.outbox_id});
      setNotice('Respuesta puesta en la bandeja de salida. Revisá su estado.');
    });
  }
  return <main className="mx-auto max-w-7xl space-y-4 p-3 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-bold">Bandeja omnicanal</h1><p className="text-sm text-slate-500">WhatsApp, Instagram y Messenger</p></div>
      {isOwner && <Link className={btn} to="/config?tab=channels">Configurar canales</Link>}
    </header>
    {notice && <p role="status" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950">{notice}</p>}
    <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(230px,32%)_minmax(0,1fr)]">
      <section className={`${card} min-w-0 p-3 ${selected ? 'hidden md:block' : ''}`}>
        <form className="space-y-2" onSubmit={e => { e.preventDefault(); setQuery(search.trim()); setOffset(0); }}>
          <div className="flex gap-2"><input className={field} placeholder="Buscar conversación" value={search} onChange={e => setSearch(e.target.value)} maxLength={100}/>
            <button className={btn} type="submit">Buscar</button></div>
          <div className="grid grid-cols-2 gap-2">
            <select className={field} value={channel} onChange={e => { setChannel(e.target.value as Channel | ''); setOffset(0); }}>
              <option value="">Todos los canales</option>{Object.entries(channelNames).map(([key,value]) => <option key={key} value={key}>{value}</option>)}
            </select>
            <select className={field} value={control} onChange={e => { setControl(e.target.value as typeof control); setOffset(0); }}>
              <option value="">Todo estado</option><option value="unread">No leídos</option><option value="human">Humano</option><option value="suggest">Sugerencias</option>
            </select>
          </div>
        </form>
        <div className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">
          {loading && <p className="p-3 text-sm">Cargando…</p>}
          {!loading && !items.length && <p className="p-3 text-sm text-slate-500">Todavía no hay conversaciones.</p>}
          {items.map(c => <button key={c.id} onClick={() => open(c.id)} className={`block w-full min-w-0 p-3 text-left ${selected === c.id ? 'bg-indigo-50 dark:bg-indigo-950' : ''}`}>
            <span className="flex justify-between gap-2 font-semibold"><span className="truncate">{c.contact_name || 'Contacto'}</span>{c.unread > 0 && <span className="rounded-full bg-indigo-600 px-2 text-xs text-white">{c.unread}</span>}</span>
            <span className="block text-xs text-slate-500">{channelNames[c.channel]} · {time(c.last_at)}</span>
            <span className="block truncate text-sm">{c.last_message || 'Mensaje sin texto'}</span>
          </button>)}
        </div>
        <div className="mt-3 flex justify-between"><button className={btn} disabled={!offset} onClick={() => setOffset(Math.max(0,offset-50))}>Anterior</button>
          <button className={btn} disabled={!more} onClick={() => setOffset(offset+50)}>Siguiente</button></div>
      </section>
      <section className={`${card} min-w-0 p-3 sm:p-5 ${selected ? '' : 'hidden md:block'}`}>
        {!selected ? <p className="text-sm text-slate-500">Seleccioná una conversación.</p> : <>
          <button className={`${btn} mb-3 md:hidden`} onClick={() => setSelected(null)}>Volver a la lista</button>
          <h2 className="text-lg font-bold">{current?.contact_name || 'Conversación'}</h2>
          <p className="text-sm text-slate-500">{current && channelNames[current.channel]} · {current?.control === 'suggest' ? 'Sugerencias habilitadas' : 'Control humano'}</p>
          {canWrite && <div className="my-3 flex flex-wrap gap-2">
            <button className={btn} disabled={busy} onClick={() => void act(async () => {
              await operate('control',selected,{control:current?.control === 'suggest' ? 'human' : 'suggest'});
            })}>{current?.control === 'suggest' ? 'Tomar control' : 'Habilitar sugerencias'}</button>
            <select aria-label="Asignar operador" className={`${field} sm:w-auto`} value={current?.assigned_uid || ''} disabled={busy}
              onChange={e => { const actor = e.target.value || null; void act(async () => { await operate('assign',selected,{actor}); }); }}>
              <option value="">Sin asignar</option>{operators.map(o => <option key={o.uid} value={o.uid}>{o.label}</option>)}
            </select>
          </div>}
          <div className="my-3 flex flex-wrap gap-2"><button className={btn} disabled={!older} onClick={() => setPage(page+1)}>Mensajes anteriores</button>
            {page > 0 && <button className={btn} onClick={() => setPage(page-1)}>Más recientes</button>}</div>
          <div className="space-y-3" aria-label="Historial">
            {messages.map(m => <article key={m.id} className={`max-w-[95%] rounded-xl p-3 text-sm ${m.direction === 'outgoing' ? 'ml-auto bg-indigo-100 text-indigo-950 dark:bg-indigo-950 dark:text-indigo-100' : 'bg-slate-100 dark:bg-slate-800'}`}>
              <p className="whitespace-pre-wrap break-words">{m.body || (m.status === 'deleted' ? 'Mensaje eliminado' : 'Mensaje sin texto')}</p>
              {(m.attachments ?? []).map(a => a.type === 'image' ? <MessageImage key={a.index} messageId={m.id} index={a.index}/> : <span key={a.index} className="block text-xs">Adjunto · {a.type}</span>)}
              <p className="mt-1 text-xs opacity-70">{time(m.occurred_at)} · {labels[m.status] || m.status}</p>
            </article>)}
          </div>
          {suggestion?.status === 'ready' && suggestion.version === current?.version && <div className="my-4 rounded-xl border border-indigo-300 p-3">
            <h3 className="font-semibold">Respuesta sugerida</h3><p className="my-2 whitespace-pre-wrap text-sm">{suggestion.answer}</p>
            {suggestion.sources?.products?.map((p,i) => <div key={i} className="my-2 flex items-center gap-2 text-xs text-slate-500">
              {p.imageUrl?.startsWith('https://') && <img src={p.imageUrl} alt="" referrerPolicy="no-referrer" className="h-12 w-12 rounded object-contain"/>}
              <span>{p.name}{p.price != null ? ` · $ ${p.price.toLocaleString('es-AR')}` : ''}</span>
            </div>)}
            {suggestion.sources?.documents?.map((d,i) => <p key={i} className="text-xs text-slate-500">Fuente · {d.title}</p>)}
            {canWrite && <button className={btn} onClick={() => { setDraft(suggestion.answer || ''); requestKey.current = null; }}>Usar borrador</button>}
          </div>}
          {suggestion && ['pending','processing'].includes(suggestion.status) && <p className="my-3 text-sm text-slate-500">Sugerencia pendiente del AI Bridge.</p>}
          {canWrite && <div className="mt-4 space-y-2">
            <textarea className={field} rows={3} maxLength={4000} placeholder="Escribir respuesta" value={draft}
              onChange={e => { setDraft(e.target.value); requestKey.current = null; }}/>
            <button className="rounded-lg bg-indigo-600 px-4 py-2 font-semibold text-white disabled:opacity-50" disabled={busy || !draft.trim()} onClick={send}>Enviar respuesta</button>
          </div>}
          {outbox.filter(o => !['accepted','cancelled'].includes(o.status)).map(o => <div key={o.id} className="my-2 rounded-lg bg-amber-100 p-2 text-sm text-amber-950">
            Salida · {o.status === 'uncertain' ? 'Resultado incierto. Verificá en el canal antes de volver a enviar.' : o.status}
            {canWrite && o.status === 'uncertain' && <button className={`${btn} ml-2`} disabled={busy} onClick={() => void act(async () => {
              const r = await channelAction<{candidate:{id:string;createdAt:string;message:string} | null}>('reconcile',{id:o.id});
              if (!r.candidate) { setCandidate(null); setNotice('No se encontró una coincidencia única. Revisá el canal antes de enviar otra vez.'); }
              else setCandidate({outboxId:o.id,...r.candidate});
            })}>Consultar canal</button>}
            {canWrite && ['pending','retry'].includes(o.status) && <button className={`${btn} ml-2`} disabled={busy || Date.parse(o.available_at)>Date.now()} onClick={() => void act(async () => { await channelAction('dispatch',{id:o.id}); })}>Procesar</button>}
          </div>)}
          {candidate && <div className="rounded-lg border border-amber-300 p-3 text-sm">
            <p>Coincidencia del canal · {time(candidate.createdAt)}</p><p>{candidate.message}</p>
            <button className={btn} disabled={busy} onClick={() => {
              if (!window.confirm('¿Esta coincidencia corresponde al envío pendiente?')) return;
              void act(async () => { await channelAction('reconcile',{id:candidate.outboxId,confirmId:candidate.id}); setCandidate(null); });
            }}>Confirmar conciliación</button>
          </div>}
          <div className="mt-5 border-t border-slate-200 pt-3 dark:border-slate-700">
            <h3 className="font-semibold">Notas internas</h3>
            {notes.map(n => <p key={n.id} className="my-2 text-sm">{n.body} <span className="text-xs text-slate-500">{time(n.created_at)}</span></p>)}
            {canWrite && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (note.trim()) void act(async () => { await operate('note',selected,{body:note.trim()}); setNote(''); }); }}>
              <input className={field} maxLength={2000} placeholder="Nota interna" value={note} onChange={e => setNote(e.target.value)}/>
              <button className={btn} disabled={busy || !note.trim()}>Guardar</button>
            </form>}
          </div>
          {canWrite && <CrmProposal key={selected} conversationId={selected}/>}
        </>}
      </section>
    </div>
  </main>;
}
