import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, Check, CheckCheck, ChevronLeft, ChevronRight, Clock, Inbox, Instagram, MessageCircle, PanelRightClose, PanelRightOpen, Search, Send, Settings2, Smile, Sparkles, Zap } from 'lucide-react';
import { insertAtSelection, quickEmojis } from '../lib/omnichannel/composer';
import { useInboxLive } from '../lib/omnichannel/useInboxLive';
import '../styles/omni-inbox.css';
import { Link } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { supabase } from '../lib/supabase';
import CrmProposal from '../components/omnichannel/CrmProposal';
import {
  channelAction, channelNames, contactLabel, loadImage, operate, rpc,
  type Channel, type Conversation, type Message, type Outbox, type Suggestion,
} from '../lib/omnichannel/api';

const btn = 'omni-button';
const field = 'omni-field';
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


function initials(name: string) {
  return (name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('') || '?').toUpperCase();
}
function Avatar({ name, channel }: { name: string; channel: Channel }) {
  const Mark = channel === 'instagram' ? Instagram : channel === 'facebook' ? Zap : MessageCircle;
  return <span className={'omni-avatar omni-avatar-' + channel} aria-hidden="true">
    {initials(name)}<span className={'omni-channel-mark omni-mark-' + channel}><Mark size={11} strokeWidth={2.5}/></span>
  </span>;
}
function dayLabel(value: string) {
  const d = new Date(value), today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Hoy';
  if (d.toDateString() === yesterday.toDateString()) return 'Ayer';
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' });
}
function clock(value: string) {
  return new Date(value).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
}
function listTime(value: string) {
  return dayLabel(value) === 'Hoy' ? clock(value) : dayLabel(value);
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
  const [emojiOpen,setEmojiOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const sendingRef = useRef(false);
  const [note,setNote] = useState('');
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  const [loading,setLoading] = useState(true);
  const requestKey = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;
  const listSeq = useRef(0), detailSeq = useRef(0);
  const [selectedConversation,setSelectedConversation] = useState<Conversation | null>(null);
  const [detailsOpen,setDetailsOpen] = useState(() => window.innerWidth >= 1440);
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1440px)');
    const update = () => setDetailsOpen(wide.matches);
    wide.addEventListener('change', update);
    return () => wide.removeEventListener('change', update);
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const previousPage = useRef(0);
  const readKey = useRef('');
  const current = selectedConversation?.id === selected ? selectedConversation : null;
  const refreshList = useCallback(async () => {
    const seq = ++listSeq.current;
    const rows = await rpc<Conversation[]>('omni_conversation_list',{
      p_channel:channel || null,p_control:control || null,p_query:query,p_offset:offset,
    });
    if (seq !== listSeq.current) return;
    const visible = rows.slice(0,50);
    setItems(visible); setMore(rows.length > 50); setLoading(false);
    const active = visible.find(c => c.id === selectedRef.current);
    if (active) setSelectedConversation(active);
  },[channel,control,query,offset]);
  const refreshDetail = useCallback(async () => {
    if (!selected) return;
    const seq = ++detailSeq.current;
    const [m,n,s,o,c] = await Promise.all([
      supabase.from('omni_messages').select('id,direction,body,status,occurred_at,attachments').eq('conversation_id',selected)
        .order('occurred_at',{ascending:false}).order('id',{ascending:false}).range(page*50,page*50+50),
      supabase.from('omni_notes').select('id,body,created_at').eq('conversation_id',selected).order('created_at',{ascending:false}).limit(30),
      supabase.from('omni_suggestions').select('id,version,status,answer,sources').eq('conversation_id',selected)
        .order('created_at',{ascending:false}).limit(1).maybeSingle(),
      supabase.from('omni_outbox').select('id,status,body,available_at,error_code').eq('conversation_id',selected)
        .order('created_at',{ascending:false}).limit(10),
      supabase.from('omni_conversations').select('id,contact_name,contact_phone,control,assigned_uid,version,unread,last_at')
        .eq('id',selected).maybeSingle(),
    ]);
    if (m.error) throw new Error('No se pudo cargar la conversación.');
    if (seq !== detailSeq.current || selectedRef.current !== selected) return;
    const rows = (m.data ?? []) as Message[];
    setMessages(rows.slice(0,50).reverse()); setOlder(rows.length > 50);
    if (!n.error) setNotes((n.data ?? []) as Note[]);
    if (!s.error) setSuggestion(s.data as Suggestion | null);
    if (!o.error) setOutbox((o.data ?? []) as Outbox[]);
    if (n.error || s.error || o.error || c.error) setNotice('No se pudieron actualizar algunos detalles de la conversación.');
    if (c.data) setSelectedConversation(previous => previous?.id === selected && c.data.version >= previous.version
      ? { ...previous, ...c.data } : previous);
  },[selected,page]);
  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 250);
    return () => window.clearTimeout(timer);
  },[search]);
  useEffect(() => {
    void refreshList().catch(e => { setNotice(e.message); setLoading(false); });
  },[refreshList]);
  useEffect(() => {
    void refreshDetail().catch(e => setNotice(e.message));
  },[refreshDetail]);
  const liveStatus = useInboxLive(selected, refreshList, refreshDetail, setNotice);
  useEffect(() => {
    if (!selected || !current?.unread || !canWrite || document.hidden) return;
    const key = selected + ':' + current.version + ':' + current.unread;
    if (readKey.current === key) return;
    readKey.current = key;
    void operate('read',selected).then(refreshList).catch(() => { readKey.current = ''; });
  },[selected,current?.unread,current?.version,canWrite,refreshList]);
  useLayoutEffect(() => {
    if (selected && canWrite && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      composerRef.current?.focus({ preventScroll: true });
    }
  }, [selected, canWrite]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (previousPage.current !== page) {
      previousPage.current = page;
      el.scrollTop = page === 0 ? el.scrollHeight : 0;
    } else if (page === 0 && stickToBottom.current) el.scrollTop = el.scrollHeight;
  },[messages,page,selected]);
  useEffect(() => { void rpc<Operator[]>('omni_operators').then(setOperators).catch(() => undefined); },[]);
  async function act(fn: () => Promise<void>) {
    setBusy(true); setNotice('');
    try { await fn(); await Promise.all([refreshList(),refreshDetail()]); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'No se pudo completar la operación.'); }
    finally { setBusy(false); }
  }
  function open(id: string) {
    if (selected === id) {
      if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) composerRef.current?.focus({ preventScroll: true });
      return;
    }
    setEmojiOpen(false);
    setSelectedConversation(items.find(c => c.id === id) ?? null);
    setSelected(id); setPage(0); stickToBottom.current = true; previousPage.current = 0; setDraft(''); setNote(''); setSuggestion(null); setMessages([]); setNotes([]); setOutbox([]); setCandidate(null);
    requestKey.current = null;
    readKey.current = '';
    setDetailsOpen(window.innerWidth >= 1440);
  }
  function addEmoji(emoji: string) {
    const input = composerRef.current;
    if (!input) return;
    const next = insertAtSelection(draft, input.selectionStart, input.selectionEnd, emoji);
    if (next.value.length > 4000) return;
    setDraft(next.value);
    requestKey.current = null;
    setEmojiOpen(false);
    window.requestAnimationFrame(() => {
      if (composerRef.current !== input) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(next.caret, next.caret);
    });
  }
  function send() {
    if (!selected || !draft.trim() || busy || sendingRef.current) return;
    const id = selected, rawDraft = draft, body = draft.trim();
    sendingRef.current = true;
    setEmojiOpen(false);
    requestKey.current ??= crypto.randomUUID();
    const key = requestKey.current;
    void act(async () => {
      const result = await operate('send',id,{body,request_key:key});
      if (!result.outbox_id) throw new Error('No se pudo registrar la salida.');
      if (requestKey.current === key) requestKey.current = null;
      if (selectedRef.current === id) setDraft(value => value === rawDraft ? '' : value);
      await channelAction('dispatch',{id:result.outbox_id});
    }).finally(() => { sendingRef.current = false; });
  }

  return <main className="omni-inbox">
    <header className="omni-page-header">
      <div><h1>Bandeja omnicanal</h1><p>WhatsApp, Instagram y Messenger</p></div>
      <div className="omni-header-actions">
        <span className={'omni-live omni-live-' + liveStatus} role="status">
          <i/>{liveStatus === 'live' ? 'En vivo' : liveStatus === 'connecting' ? 'Conectando' : 'Sincronización periódica'}
        </span>
        {isOwner && <button className="omni-button" disabled={busy} onClick={() => void act(async () => {
          await channelAction('contacts');
          setNotice('Contactos de WhatsApp actualizados.');
        })}>Actualizar contactos</button>}
        {isOwner && <Link className="omni-button" to="/config?tab=channels"><Settings2 size={16}/> <span>Configurar canales</span></Link>}
      </div>
    </header>
    {notice && <div role="status" className="omni-warning">{notice}
      <button className="omni-dismiss" aria-label="Cerrar aviso" onClick={() => setNotice('')}>×</button>
    </div>}
    <div className="omni-container">
      <div className={'omni-workspace' + (selected ? ' has-selection' : '') + (detailsOpen && selected ? ' details-open' : '')}>
        <section className="omni-list" aria-label="Conversaciones">
          <div className="omni-list-tools">
            <div className="omni-section-heading"><h2>Conversaciones</h2><span className="omni-count">{items.length}{more ? '+' : ''}</span></div>
            <label className="omni-search"><Search size={17}/><input placeholder="Buscar contacto o mensaje" value={search}
              maxLength={100} onChange={e => setSearch(e.target.value)}/></label>
            <div className="omni-filters" aria-label="Filtrar por canal">
              {(['', 'whatsapp', 'instagram', 'facebook'] as const).map(c => <button key={c || 'all'} type="button"
                className={channel === c ? 'is-active' : ''} aria-pressed={channel === c}
                onClick={() => { setChannel(c); setOffset(0); }}>{c ? channelNames[c] : 'Todos'}</button>)}
            </div>
            <label className="omni-status-filter"><span>Estado</span>
              <select value={control} onChange={e => { setControl(e.target.value as typeof control); setOffset(0); }}>
                <option value="">Todos</option><option value="unread">No leídos</option><option value="human">Humano</option><option value="suggest">Sugerencias</option>
              </select>
            </label>
          </div>
          <div className="omni-conversation-list">
            {loading && <p className="omni-empty-small">Cargando conversaciones…</p>}
            {!loading && !items.length && <p className="omni-empty-small">No hay conversaciones para mostrar.</p>}
            {items.map(c => <button key={c.id} type="button" onClick={() => open(c.id)}
              className={'omni-conversation' + (selected === c.id ? ' is-selected' : '')} aria-pressed={selected === c.id}>
              <Avatar name={contactLabel(c)} channel={c.channel}/>
              <span className="omni-conversation-text">
                <span className="omni-conversation-top"><strong>{contactLabel(c)}</strong><time>{listTime(c.last_at)}</time></span>
                <span className="omni-conversation-bottom"><span>{c.last_message || 'Mensaje sin texto'}</span>
                  {c.unread > 0 && <b aria-label={c.unread + ' sin leer'}>{c.unread}</b>}</span>
                <small>{channelNames[c.channel]}{c.channel === 'whatsapp' && c.contact_phone && contactLabel(c) !== c.contact_phone ? ` · ${c.contact_phone}` : ''}</small>
              </span>
            </button>)}
          </div>
          {(offset > 0 || more) && <div className="omni-pagination">
            <button className="omni-button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 50))}><ChevronLeft size={15}/> Anterior</button>
            <button className="omni-button" disabled={!more} onClick={() => setOffset(offset + 50)}>Siguiente <ChevronRight size={15}/></button>
          </div>}
        </section>
        <section className="omni-thread" aria-label="Conversación">
          {!selected ? <div className="omni-no-selection"><span><Inbox size={29}/></span><h2>Seleccioná una conversación</h2>
            <p>Elegí un contacto para ver sus mensajes y responder.</p></div> : <>
            <header className="omni-thread-header">
              <button type="button" className="omni-icon-button omni-back" aria-label="Volver a conversaciones"
                onClick={() => { setSelected(null); setDetailsOpen(false); }}><ArrowLeft size={19}/></button>
              {current && <Avatar name={contactLabel(current)} channel={current.channel}/>}
              <div className="omni-thread-title"><h2>{current ? contactLabel(current) : 'Conversación'}</h2>
                <p>{current ? channelNames[current.channel] : 'Canal'}{current?.channel === 'whatsapp' && current.contact_phone && contactLabel(current) !== current.contact_phone ? ` · ${current.contact_phone}` : ''} <span>·</span> {current?.control === 'suggest' ? 'Con sugerencias' : 'Control humano'}</p></div>
              <button type="button" className="omni-icon-button" aria-label={detailsOpen ? 'Cerrar detalles del contacto' : 'Abrir detalles del contacto'}
                aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)}>
                {detailsOpen ? <PanelRightClose size={19}/> : <PanelRightOpen size={19}/>}
              </button>
            </header>
            <div className="omni-history" ref={scrollRef} aria-label="Historial de mensajes" onScroll={e => {
              const el = e.currentTarget; stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
            }}>
              <div className="omni-history-inner">
                <div className="omni-history-nav">
                  {older && <button className="omni-button" onClick={() => setPage(page + 1)}>Mensajes anteriores</button>}
                  {page > 0 && <button className="omni-button" onClick={() => setPage(page - 1)}>Más recientes</button>}
                </div>
                {messages.map((m, i) => <div key={m.id}>
                  {(i === 0 || dayLabel(messages[i-1].occurred_at) !== dayLabel(m.occurred_at)) &&
                    <div className="omni-date"><span>{dayLabel(m.occurred_at)}</span></div>}
                  <article className={'omni-message omni-message-' + m.direction}>
                    <p>{m.body || (m.status === 'deleted' ? 'Mensaje eliminado' : 'Mensaje sin texto')}</p>
                    {(m.attachments ?? []).map(a => a.type === 'image' ? <MessageImage key={a.index} messageId={m.id} index={a.index}/> :
                      <span key={a.index} className="omni-muted">Adjunto · {a.type}</span>)}
                    <div className="omni-message-meta"><time>{clock(m.occurred_at)}</time>
                      {m.direction === 'outgoing' && <span title={labels[m.status] || m.status} aria-label={labels[m.status] || m.status}>
                        {m.status === 'failed' ? <AlertCircle size={14}/> :
                          m.status === 'read' || m.status === 'delivered' ? <CheckCheck size={14}/> :
                          m.status === 'sent' ? <Check size={14}/> : <Clock size={14}/>}</span>}
                    </div>
                  </article>
                </div>)}
                {!messages.length && <p className="omni-empty-small">No hay mensajes para mostrar.</p>}
              </div>
            </div>
            <div className="omni-compose-area">
          {suggestion?.status === 'ready' && suggestion.version === current?.version && <div className="omni-suggestion">
            <h3 className="omni-suggestion-title"><Sparkles size={16}/> Respuesta sugerida</h3><p className="my-2 whitespace-pre-wrap text-sm">{suggestion.answer}</p>
            {suggestion.sources?.products?.map((p,i) => <div key={i} className="my-2 flex items-center gap-2 text-xs omni-muted">
              {p.imageUrl?.startsWith('https://') && <img src={p.imageUrl} alt="" referrerPolicy="no-referrer" className="h-12 w-12 rounded object-contain"/>}
              <span>{p.name}{p.price != null ? ` · $ ${p.price.toLocaleString('es-AR')}` : ''}</span>
            </div>)}
            {suggestion.sources?.documents?.map((d,i) => <p key={i} className="text-xs omni-muted">Fuente · {d.title}</p>)}
            {canWrite && <button className={btn} onClick={() => { setDraft(suggestion.answer || ''); requestKey.current = null; }}>Usar borrador</button>}
          </div>}
          {suggestion && ['pending','processing'].includes(suggestion.status) && <p className="my-3 text-sm omni-muted">Sugerencia pendiente del AI Bridge.</p>}
          {outbox.filter(o => !['accepted','cancelled'].includes(o.status)).map(o => <div key={o.id} className="omni-warning">
            Salida · {o.status === 'uncertain' ? 'Resultado incierto. Verificá en el canal antes de volver a enviar.' : o.status}
            {canWrite && o.status === 'uncertain' && <button className={`${btn} ml-2`} disabled={busy} onClick={() => void act(async () => {
              const r = await channelAction<{candidate:{id:string;createdAt:string;message:string} | null}>('reconcile',{id:o.id});
              if (!r.candidate) { setCandidate(null); setNotice('No se encontró una coincidencia única. Revisá el canal antes de enviar otra vez.'); }
              else setCandidate({outboxId:o.id,...r.candidate});
            })}>Consultar canal</button>}
            {canWrite && ['pending','retry'].includes(o.status) && <button className={`${btn} ml-2`} disabled={busy || Date.parse(o.available_at)>Date.now()} onClick={() => void act(async () => { await channelAction('dispatch',{id:o.id}); })}>Procesar</button>}
          </div>)}
          {candidate && <div className="omni-warning">
            <p>Coincidencia del canal · {time(candidate.createdAt)}</p><p>{candidate.message}</p>
            <button className={btn} disabled={busy} onClick={() => {
              if (!window.confirm('¿Esta coincidencia corresponde al envío pendiente?')) return;
              void act(async () => { await channelAction('reconcile',{id:candidate.outboxId,confirmId:candidate.id}); setCandidate(null); });
            }}>Confirmar conciliación</button>
          </div>}

              {canWrite ? <>
                {emojiOpen && <div className="omni-emoji-picker" role="group" aria-label="Emojis"
                  onKeyDown={e => { if (e.key === 'Escape') { setEmojiOpen(false); composerRef.current?.focus(); } }}>
                  {quickEmojis.map(emoji => <button type="button" key={emoji} aria-label={'Insertar ' + emoji}
                    onMouseDown={e => e.preventDefault()} onClick={() => addEmoji(emoji)}>{emoji}</button>)}
                </div>}
                <form className="omni-composer" onSubmit={e => { e.preventDefault(); send(); }}>
                <button type="button" className="omni-icon-button omni-emoji-toggle" aria-label="Elegir emoji"
                  aria-expanded={emojiOpen} onClick={() => setEmojiOpen(!emojiOpen)}><Smile size={20}/></button>
                <textarea ref={composerRef} aria-label="Escribir mensaje" placeholder="Escribí un mensaje…" rows={1} maxLength={4000} value={draft}
                  onChange={e => { setDraft(e.target.value); requestKey.current = null; }}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) send(); } }}/>
                <button type="submit" className="omni-send" aria-label="Enviar respuesta" disabled={busy || !draft.trim()}><Send size={18}/></button>
                </form>
              </> : <p className="omni-muted">Tenés acceso de lectura a esta conversación.</p>}
            </div>
          </>}
        </section>
        {selected && detailsOpen && <>
          <button className="omni-details-backdrop" aria-label="Cerrar detalles" onClick={() => setDetailsOpen(false)}/>
          <aside className="omni-details" aria-label="Detalles del contacto">
            <div className="omni-details-heading"><h2>Detalles del contacto</h2>
              <button type="button" className="omni-icon-button" aria-label="Cerrar detalles" onClick={() => setDetailsOpen(false)}><PanelRightClose size={17}/></button>
            </div>
            {current && <div className="omni-contact-card"><Avatar name={contactLabel(current)} channel={current.channel}/>
              <div><strong>{contactLabel(current)}</strong><p>{channelNames[current.channel]}{current.channel === 'whatsapp' && current.contact_phone && contactLabel(current) !== current.contact_phone ? ` · ${current.contact_phone}` : ''}</p></div></div>}
            {canWrite && <section className="omni-detail-section"><h3>Gestión</h3>
              <button className="omni-button" disabled={busy} onClick={() => void act(async () => {
                await operate('control',selected,{control:current?.control === 'suggest' ? 'human' : 'suggest'});
              })}>{current?.control === 'suggest' ? 'Tomar control' : 'Habilitar sugerencias'}</button>
              <label className="omni-detail-label">Operador
                <select className="omni-field" aria-label="Asignar operador" value={current?.assigned_uid || ''} disabled={busy}
                  onChange={e => { const actor = e.target.value || null; void act(async () => { await operate('assign',selected,{actor}); }); }}>
                  <option value="">Sin asignar</option>{operators.map(o => <option key={o.uid} value={o.uid}>{o.label}</option>)}
                </select>
              </label>
            </section>}
            <section className="omni-detail-section"><h3>Notas internas</h3>
              {notes.map(n => <div key={n.id} className="omni-note"><p>{n.body}</p><small>{time(n.created_at)}</small></div>)}
              {!notes.length && <p className="omni-muted">Sin notas internas.</p>}
              {canWrite && <form className="omni-note-form" onSubmit={e => { e.preventDefault(); if (note.trim()) void act(async () => {
                await operate('note',selected,{body:note.trim()}); setNote('');
              }); }}>
                <input className="omni-field" maxLength={2000} placeholder="Agregar nota interna" value={note} onChange={e => setNote(e.target.value)}/>
                <button className="omni-button" disabled={busy || !note.trim()}>Guardar</button>
              </form>}
            </section>
            {canWrite && <CrmProposal key={selected} conversationId={selected}/>}
          </aside>
        </>}
      </div>
    </div>
  </main>;
}
