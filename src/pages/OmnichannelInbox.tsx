import SuggestionFeedback from '../components/omnichannel/SuggestionFeedback';
import ForwardDialog from '../components/omnichannel/ForwardDialog';
import MessageMenu from '../components/omnichannel/MessageMenu';
import MessageAudio from '../components/omnichannel/MessageAudio';
import MessageImage from '../components/omnichannel/MessageImage';
import { mediaSpec } from '../../supabase/functions/_shared/omniMedia';
import { createVoiceRecorder, recordingFile } from '../lib/omnichannel/mediaRecorder';
import { microphonePolicyAllowed, microphoneIssueFromError, type MicrophoneIssue } from '../lib/omnichannel/microphone';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, Check, CheckCheck, ChevronLeft, ChevronRight, Clock, Inbox, Instagram, MessageCircle, PanelRightClose, PanelRightOpen, Search, Send, Settings2, Smile, Sparkles, Zap, Paperclip, Mic, Square, X, Download, UserRound } from 'lucide-react';
import { insertAtSelection, quickEmojis } from '../lib/omnichannel/composer';
import { useInboxLive } from '../lib/omnichannel/useInboxLive';
import '../styles/omni-inbox.css';
import { Link, useOutletContext } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { supabase } from '../lib/supabase';
import {
  channelAction, channelNames, contactLabel, loadMedia, operate, rpc,
  type Channel, type Conversation, type Message, type Outbox, type Suggestion,
} from '../lib/omnichannel/api';

const btn = 'omni-button';
const field = 'omni-field';
type Note = { id: string; body: string; created_at: string };
type Operator = { uid: string; label: string };
const labels: Record<string,string> = { received:'Recibido', sent:'Enviado', delivered:'Entregado', read:'Leído', failed:'Falló', deleted:'Eliminado' };
const time = (value: string) => new Date(value).toLocaleString('es-AR',{ dateStyle:'short',timeStyle:'short' });

const MessageMedia=memo(function MessageMedia({messageId,index,kind,filename}: {messageId:string;index:number;kind:string;filename?:string}) {
  const [url,setUrl]=useState(''), [error,setError]=useState(''), [busy,setBusy]=useState(false);
  const current=useRef(''), mounted=useRef(true);
  useEffect(() => { mounted.current=true; return () => { mounted.current=false; if(current.current) URL.revokeObjectURL(current.current); }; },[]);
  async function openMedia() {
    setBusy(true); setError('');
    try {
      const blob=await loadMedia(messageId,index);
      const next=URL.createObjectURL(blob);
      if (!mounted.current) { URL.revokeObjectURL(next); return; }
      if (kind === 'file') {
        const a=document.createElement('a'); a.href=next; a.download=filename || 'archivo'; a.click();
        window.setTimeout(()=>URL.revokeObjectURL(next),10000);
      } else { current.current=next; setUrl(next); }
    } catch { if(mounted.current) setError('Adjunto no disponible.'); }
    finally { if(mounted.current) setBusy(false); }
  }
  if (url && (kind === 'image' || kind === 'sticker')) return <img src={url} alt={kind === 'sticker' ? 'Sticker' : 'Imagen'} className="omni-media-preview"/>;
  if (url && kind === 'audio') return <audio className="omni-media-player" src={url} controls preload="metadata"/>;
  if (url && kind === 'video') return <video className="omni-media-preview" src={url} controls preload="metadata"/>;
  const label=kind === 'image' ? 'Ver imagen' : kind === 'sticker' ? 'Ver sticker' : kind === 'audio' ? 'Escuchar audio' : kind === 'video' ? 'Ver video' : 'Descargar archivo';
  return <div className="mt-2"><button type="button" className={btn} disabled={busy} onClick={()=>void openMedia()}>
    {kind === 'file' && <Download size={15}/>} {busy ? 'Cargando…' : label}</button>
    {error && <span className="ml-2 text-xs text-rose-600">{error}</span>}</div>;
});
function AttachmentPreview({file}: {file:File}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{ const next=URL.createObjectURL(file); setUrl(next); return ()=>URL.revokeObjectURL(next); },[file]);
  if (!url) return null;
  if (file.type.startsWith('image/')) return <img src={url} alt="Vista previa" className="omni-media-preview"/>;
  if (file.type.startsWith('audio/')) return <audio src={url} controls preload="auto" className="omni-media-player"/>;
  if (file.type.startsWith('video/')) return <video src={url} controls className="omni-media-preview"/>;
  return null;
}

function sameData<T>(a:T,b:T):T {
  return a === b || JSON.stringify(a) === JSON.stringify(b) ? a : b;
}
function retainRows<T extends {id:string}>(previous:T[],next:T[]):T[] {
  const old=new Map(previous.map(row=>[row.id,row]));
  const rows=next.map(row=>old.has(row.id) ? sameData(old.get(row.id)!,row) : row);
  return rows.length === previous.length && rows.every((row,i)=>row === previous[i]) ? previous : rows;
}

function messageSummary(body?:string | null, kind?:string) {
  if (body?.trim()) return body.replace(/\s+/g,' ').slice(0,180);
  const kinds:Record<string,string>={image:'Foto',audio:'Audio',video:'Video',file:'Archivo',sticker:'Sticker',deleted:'Mensaje eliminado'};
  return kinds[kind || ''] || 'Mensaje';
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
  const setMobileChrome=useOutletContext<{setMobileChrome:(v:{hideHeader:boolean;hideBottomNav:boolean})=>void} | null>()?.setMobileChrome;
  const canWrite = isOwner || permissions.pedidos?.write === true;
  const [channel,setChannel] = useState<Channel | ''>('');
  const [control,setControl] = useState<'' | 'human' | 'suggest' | 'unread'>('');
  const [search,setSearch] = useState('');
  const [query,setQuery] = useState('');
  const [offset,setOffset] = useState(0);
  const [items,setItems] = useState<Conversation[]>([]);
  const [more,setMore] = useState(false);
  const [selected,setSelected] = useState<string | null>(null);
  useEffect(()=>{
    if (!setMobileChrome) return;
    const narrow=window.matchMedia('(max-width:760px), (max-height:500px) and (max-width:1100px)');
    const update=()=>setMobileChrome({hideHeader:Boolean(selected && narrow.matches),hideBottomNav:Boolean(selected && narrow.matches)});
    update(); narrow.addEventListener('change',update);
    return ()=>{narrow.removeEventListener('change',update);setMobileChrome({hideHeader:false,hideBottomNav:false});};
  },[selected,setMobileChrome]);
  const [messages,setMessages] = useState<Message[]>([]);
  const [older,setOlder] = useState(false);
  const [page,setPage] = useState(0);
  const [notes,setNotes] = useState<Note[]>([]);
  const [suggestion,setSuggestion] = useState<Suggestion | null>(null);
  const [outbox,setOutbox] = useState<Outbox[]>([]);
  const [candidate,setCandidate] = useState<{outboxId:string;id:string;createdAt:string;message:string} | null>(null);
  const [operators,setOperators] = useState<Operator[]>([]);
  const [draft,setDraft] = useState('');
  const [replyTo,setReplyTo] = useState<Message | null>(null);
  const [forwardSource,setForwardSource] = useState<Message | null>(null);
  const [emojiOpen,setEmojiOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const sendingRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attachment,setAttachment]=useState<File | null>(null);
  const [sticker,setSticker]=useState(false);
  const [voice,setVoice]=useState(false);
  const [recording,setRecording]=useState(false);
  const [converting,setConverting]=useState(false);
  const [requestingMic,setRequestingMic]=useState(false);
  const [micIssue,setMicIssue]=useState<MicrophoneIssue | null>(null);
  const [recordSeconds,setRecordSeconds]=useState(0);
  const mediaKey=useRef(''), uploaded=useRef('');
  const recorder=useRef<MediaRecorder | null>(null), stream=useRef<MediaStream | null>(null);
  const recordingTimer=useRef<number | null>(null), recordingGeneration=useRef(0);
  const wakeLock=useRef<WakeLockSentinel | null>(null);
  const releaseWakeLock=useCallback(()=>{
    const lock=wakeLock.current; wakeLock.current=null;
    if (lock && !lock.released) void lock.release().catch(()=>undefined);
  },[]);
  const stopRecording=useCallback((cancel=false) => {
    if (cancel) recordingGeneration.current++;
    if (recordingTimer.current !== null) { window.clearTimeout(recordingTimer.current); recordingTimer.current=null; }
    releaseWakeLock();
    const rec=recorder.current;
    let active=Boolean(rec && rec.state !== 'inactive');
    if (active) {
      if (!cancel) setConverting(true);
      try { rec?.stop(); } catch { active=false; setConverting(false); }
    }
    // Wait for the final dataavailable event before closing an active track.
    if (cancel || !active) { stream.current?.getTracks().forEach(t=>t.stop()); stream.current=null; }
    setRecording(false);
    if (cancel) { setRequestingMic(false); setConverting(false); }
  },[releaseWakeLock]);
  useEffect(()=>()=>{ recordingGeneration.current++; if(recordingTimer.current !== null) window.clearTimeout(recordingTimer.current);
    if(recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
    stream.current?.getTracks().forEach(t=>t.stop()); releaseWakeLock(); },[releaseWakeLock]);
  useEffect(()=>{
    if (!recording) {setRecordSeconds(0);return;}
    const start=Date.now();
    const timer=window.setInterval(()=>setRecordSeconds(Math.floor((Date.now()-start)/1000)),500);
    return ()=>window.clearInterval(timer);
  },[recording]);
  function clearAttachment() {
    setAttachment(null); setSticker(false); setVoice(false); mediaKey.current=''; uploaded.current='';
    if (fileRef.current) fileRef.current.value='';
  }
  function chooseFile(file:File, isVoice=false) {
    if (!current || !mediaSpec(file.name,file.type,file.size,current.channel,isVoice,false)) {
      setNotice('Formato o tamaño no admitido por este canal.'); return;
    }
    setNotice(''); setAttachment(file); setVoice(isVoice); setSticker(false);
    mediaKey.current=crypto.randomUUID(); uploaded.current='';
  }
  async function startRecording() {
    if (!current || recording || converting || requestingMic || busy || attachment) return;
    setMicIssue(null);
    if (!window.isSecureContext) { setMicIssue('secure'); return; }
    if (microphonePolicyAllowed() === false) { setMicIssue('policy'); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setMicIssue('unsupported'); return;
    }
    const id=current.id, ch=current.channel, gen=++recordingGeneration.current;
    setRequestingMic(true); setNotice('');
    try {
      let mic:MediaStream;
      try {
        mic=await navigator.mediaDevices.getUserMedia({audio:{
          channelCount:{ideal:1},sampleRate:{ideal:48000},echoCancellation:{ideal:true},
          noiseSuppression:{ideal:false},autoGainControl:{ideal:true}
        }});
      } catch (error) {
        if (microphoneIssueFromError(error) !== 'constraints') throw error;
        mic=await navigator.mediaDevices.getUserMedia({audio:true});
      }
      if (gen !== recordingGeneration.current || selectedRef.current !== id) { mic.getTracks().forEach(t=>t.stop()); return; }
      stream.current=mic;
      window.dispatchEvent(new CustomEvent('omni-audio-play',{detail:null}));
      const rec=createVoiceRecorder(mic), chunks:Blob[]=[];
      recorder.current=rec;
      rec.ondataavailable=e=>{ if(e.data.size) chunks.push(e.data); };
      rec.onerror=()=>{
        setNotice('La grabación se interrumpió. Revisá el audio antes de enviarlo.');
        if (rec.state !== 'inactive') stopRecording();
      };
      rec.onstop=async()=>{
        mic.getTracks().forEach(t=>t.stop());
        if (stream.current === mic) stream.current=null;
        if (recorder.current === rec) recorder.current=null;
        if(gen !== recordingGeneration.current || selectedRef.current !== id) return;
        if (recordingTimer.current !== null) { window.clearTimeout(recordingTimer.current); recordingTimer.current=null; }
        releaseWakeLock(); setRecording(false); setConverting(true);
        try {
          const file=await recordingFile(new Blob(chunks,{type:rec.mimeType || chunks[0]?.type || 'audio/webm'}),ch === 'whatsapp');
          if(gen === recordingGeneration.current && selectedRef.current === id) chooseFile(file,ch === 'whatsapp');
        } catch(e) { setNotice(e instanceof Error ? e.message : 'No se pudo procesar el audio.'); }
        finally { if(gen === recordingGeneration.current) setConverting(false); }
      };
      rec.start(250); setRecording(true);
      for (const track of mic.getAudioTracks()) {
        track.onmute=()=>{ if (gen === recordingGeneration.current && rec.state === 'recording')
          setNotice('El micrófono se interrumpió. Revisá la grabación antes de enviarla.'); };
        track.onended=()=>{ if (gen === recordingGeneration.current && rec.state === 'recording') {
          setNotice('El micrófono se desconectó. Revisá el audio grabado.'); stopRecording();
        }};
      }
      if (navigator.wakeLock?.request) {
        void navigator.wakeLock.request('screen').then(lock=>{
          if (gen !== recordingGeneration.current || rec.state !== 'recording') void lock.release().catch(()=>undefined);
          else wakeLock.current=lock;
        }).catch(()=>undefined);
      }
      recordingTimer.current=window.setTimeout(()=>stopRecording(),120000);
    } catch (e) {
      stream.current?.getTracks().forEach(t=>t.stop()); stream.current=null;
      if (gen === recordingGeneration.current) {
        setMicIssue(microphoneIssueFromError(e));
      }
    } finally { if (gen === recordingGeneration.current) setRequestingMic(false); }
  }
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
  const inboxRef=useRef<HTMLElement>(null);
  const historyInner=useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const previousPage = useRef(0);
  const readKey = useRef('');
  const current = selectedConversation?.id === selected ? selectedConversation : null;
  const handlingLabel = (c: Conversation) => c.control === 'suggest' ? 'IA'
    : c.assigned_uid ? 'Humano · ' + (operators.find(o => o.uid === c.assigned_uid)?.label ?? 'Asignado')
    : 'Humano · sin asignar';
  const refreshList = useCallback(async () => {
    const seq = ++listSeq.current;
    const rows = await rpc<Conversation[]>('omni_conversation_list',{
      p_channel:channel || null,p_control:control || null,p_query:query,p_offset:offset,
    });
    if (seq !== listSeq.current) return;
    const visible = rows.slice(0,50);
    setItems(previous=>retainRows(previous,visible)); setMore(rows.length > 50); setLoading(false);
    const active = visible.find(c => c.id === selectedRef.current);
    if (active) setSelectedConversation(previous=>previous?.id === active.id ? sameData(previous,active) : active);
  },[channel,control,query,offset]);
  const refreshDetail = useCallback(async () => {
    if (!selected) return;
    const seq = ++detailSeq.current;
    const [m,n,s,o,c] = await Promise.all([
      supabase.from('omni_messages').select('id,external_id,platform_message_id,direction,body,status,occurred_at,attachments,reply_to_external_id,reply_preview,forwarded').eq('conversation_id',selected)
        .order('occurred_at',{ascending:false}).order('id',{ascending:false}).range(page*50,page*50+50),
      supabase.from('omni_notes').select('id,body,created_at').eq('conversation_id',selected).order('created_at',{ascending:false}).limit(30),
      supabase.from('omni_suggestions').select('id,version,status,answer,sources').eq('conversation_id',selected)
        .order('created_at',{ascending:false}).limit(1).maybeSingle(),
      supabase.from('omni_outbox').select('id,status,body,available_at,error_code,auto_suggestion_id').eq('conversation_id',selected)
        .order('created_at',{ascending:false}).limit(10),
      supabase.from('omni_conversations').select('id,contact_name,contact_phone,control,assigned_uid,version,unread,last_at')
        .eq('id',selected).maybeSingle(),
    ]);
    if (m.error) throw new Error('No se pudo cargar la conversación.');
    if (seq !== detailSeq.current || selectedRef.current !== selected) return;
    const rows = (m.data ?? []) as Message[];
    setMessages(previous=>retainRows(previous,rows.slice(0,50).reverse())); setOlder(rows.length > 50);
    if (!n.error) setNotes(previous=>retainRows(previous,(n.data ?? []) as Note[]));
    if (!s.error) setSuggestion(previous=>sameData(previous,s.data as Suggestion | null));
    if (!o.error) setOutbox(previous=>retainRows(previous,(o.data ?? []) as Outbox[]));
    if (n.error || s.error || o.error || c.error) setNotice('No se pudieron actualizar algunos detalles de la conversación.');
    const contactData=c.data;
    if (contactData) setSelectedConversation(previous => previous?.id === selected && contactData.version >= previous.version
      ? sameData(previous,{ ...previous, ...contactData }) : previous);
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
  useLayoutEffect(()=>{
    const el=inboxRef.current, viewport=window.visualViewport;
    if (!el || !viewport) return;
    const update=()=>{
      if (viewport.scale > 1.05) return;
      el.style.setProperty('--omni-vv-height',viewport.height+'px');
      el.style.setProperty('--omni-vv-top',viewport.offsetTop+'px');
    };
    update(); viewport.addEventListener('resize',update); viewport.addEventListener('scroll',update);
    return ()=>{viewport.removeEventListener('resize',update);viewport.removeEventListener('scroll',update);
      el.style.removeProperty('--omni-vv-height');el.style.removeProperty('--omni-vv-top');};
  },[]);
  useLayoutEffect(()=>{
    const inner=historyInner.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const observer=new ResizeObserver(()=>{
      const el=scrollRef.current;
      if (el && page === 0 && stickToBottom.current) el.scrollTop=el.scrollHeight;
    });
    observer.observe(inner); return ()=>observer.disconnect();
  },[selected,page]);
  useLayoutEffect(()=>{
    const el=composerRef.current;
    if (el) {el.style.height='auto';el.style.height=Math.min(130,el.scrollHeight)+'px';}
  },[draft,selected]);
  useEffect(() => { void rpc<Operator[]>('omni_operators').then(setOperators).catch(() => undefined); },[]);
  async function act(fn: () => Promise<void>) {
    setBusy(true); setNotice('');
    try { await fn(); await Promise.all([refreshList(),refreshDetail()]); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'No se pudo completar la operación.'); }
    finally { setBusy(false); }
  }
  function open(id: string) {
    if (sendingRef.current) return;
    if (selected === id) {
      if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) composerRef.current?.focus({ preventScroll: true });
      return;
    }
    stopRecording(true); setConverting(false); clearAttachment(); setReplyTo(null); setForwardSource(null); setMicIssue(null);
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
    if (!selected || (!draft.trim() && !attachment) || busy || sendingRef.current || recording || converting || requestingMic) return;
    const id=selected, rawDraft=draft, body=draft.trim(), file=attachment, target=replyTo;
    sendingRef.current=true; setEmojiOpen(false);
    void act(async()=>{
      let outboxId: string | undefined;
      if (file) {
        if (!current) throw new Error('Conversación inválida.');
        const spec=mediaSpec(file.name,file.type,file.size,current.channel,voice,sticker);
        if (!spec) throw new Error('Formato o tamaño no admitido por este canal.');
        mediaKey.current ||= crypto.randomUUID();
        const key=mediaKey.current;
        if (!uploaded.current) {
          const prepared=await channelAction<{id:string;path:string;token:string;mime:string}>('media-prepare',{
            conversation:id,filename:file.name,mime:file.type,size:file.size,voice,sticker,
          });
          const {error}=await supabase.storage.from('omni-private-media').uploadToSignedUrl(prepared.path,prepared.token,file,{contentType:prepared.mime});
          if (error) throw new Error('No se pudo subir el adjunto.');
          await channelAction('media-ready',{id:prepared.id,conversation:id});
          uploaded.current=prepared.id;
        }
        const result=await rpc<{outbox_id?:string}>('omni_queue_media',{p_conversation:id,p_media:uploaded.current,p_key:key});
        outboxId=result.outbox_id;
        if (!outboxId) throw new Error('No se pudo registrar el adjunto.');
        clearAttachment();
      } else {
        requestKey.current ??= crypto.randomUUID();
        const key=requestKey.current;
        const result=target
          ? await rpc<{outbox_id?:string}>('omni_queue_reply',{p_conversation:id,p_target:target.id,p_body:body,p_key:key})
          : await operate('send',id,{body,request_key:key});
        outboxId=result.outbox_id;
        if (!outboxId) throw new Error('No se pudo registrar la salida.');
        if (requestKey.current === key) requestKey.current=null;
        if (selectedRef.current === id) { setDraft(value=>value === rawDraft ? '' : value); setReplyTo(null); }
      }
      await channelAction('dispatch',{id:outboxId});
    }).finally(()=>{ sendingRef.current=false; if(selectedRef.current === id) composerRef.current?.focus({preventScroll:true}); });
  }

  return <main ref={inboxRef} className="omni-inbox">
  {forwardSource && <ForwardDialog source={forwardSource} onClose={()=>setForwardSource(null)} onQueued={()=>{
    setForwardSource(null); setNotice('Reenvío puesto en la bandeja de salida.');
    void refreshList().catch(()=>undefined); void refreshDetail().catch(()=>undefined);
  }}/>}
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
                <option value="">Todos</option><option value="unread">No leídos</option><option value="human">Humano</option><option value="suggest">IA</option>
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
                <span className={'omni-handling ' + (c.control === 'suggest' ? 'is-ai' : 'is-human')}>
                  {c.control === 'suggest' ? <Sparkles size={12} aria-hidden="true"/> : <UserRound size={12} aria-hidden="true"/>}
                  <span>{handlingLabel(c)}</span>
                </span>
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
                onClick={() => { if (sendingRef.current) return; stopRecording(true); setConverting(false); clearAttachment(); setSelected(null); setDetailsOpen(false); }}><ArrowLeft size={19}/></button>
              {current && <Avatar name={contactLabel(current)} channel={current.channel}/>}
              <div className="omni-thread-title"><h2>{current ? contactLabel(current) : 'Conversación'}</h2>
                <p>{current ? channelNames[current.channel] : 'Canal'}{current?.channel === 'whatsapp' && current.contact_phone && contactLabel(current) !== current.contact_phone ? ` · ${current.contact_phone}` : ''} <span>·</span> {current?.control === 'suggest' ? 'Con IA' : 'Control humano'}</p></div>
              <button type="button" className="omni-icon-button" aria-label={detailsOpen ? 'Cerrar detalles del contacto' : 'Abrir detalles del contacto'}
                aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)}>
                {detailsOpen ? <PanelRightClose size={19}/> : <PanelRightOpen size={19}/>}
              </button>
            </header>
            <div className="omni-history" ref={scrollRef} aria-label="Historial de mensajes" onScroll={e => {
              const el = e.currentTarget; stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
            }}>
              <div className="omni-history-inner" ref={historyInner}>
                <div className="omni-history-nav">
                  {older && <button className="omni-button" onClick={() => setPage(page + 1)}>Mensajes anteriores</button>}
                  {page > 0 && <button className="omni-button" onClick={() => setPage(page - 1)}>Más recientes</button>}
                </div>
                {messages.map((m, i) => <div key={m.id}>
                  {(i === 0 || dayLabel(messages[i-1].occurred_at) !== dayLabel(m.occurred_at)) &&
                    <div className="omni-date"><span>{dayLabel(m.occurred_at)}</span></div>}
                  <div className={'omni-message-row omni-message-row-' + m.direction} id={'omni-msg-' + m.id}>
                  <article className={'omni-message omni-message-' + m.direction}>
                    {m.forwarded && <div className="omni-forward-label">↪ Reenviado</div>}
                    {(m.reply_preview || m.reply_to_external_id) && <button type="button" className="omni-quote"
                      onClick={()=>{
                        const target=m.reply_preview?.id && document.getElementById('omni-msg-' + m.reply_preview.id);
                        if (target) { target.scrollIntoView({block:'center',behavior:'smooth'}); target.classList.add('omni-quote-flash');
                          window.setTimeout(()=>target.classList.remove('omni-quote-flash'),1600); }
                        else setNotice('El mensaje citado no está en esta página.');
                      }}>
                      <strong>Respuesta a</strong><span>{messageSummary(m.reply_preview?.body,m.reply_preview?.kind)}</span>
                    </button>}
                    {(m.body || !m.attachments?.length) && <p>{m.body || (m.status === 'deleted' ? 'Mensaje eliminado' : 'Mensaje sin texto')}</p>}
                    {(m.attachments ?? []).map(a => a.type === 'image' || a.type === 'sticker'
                      ? <MessageImage key={a.index} messageId={m.id} index={a.index} filename={a.filename} sticker={a.type === 'sticker'}/>
                      : a.type === 'audio'
                        ? <MessageAudio key={a.index} messageId={m.id} index={a.index} filename={a.filename}/>
                        : ['video','file'].includes(a.type)
                        ? <MessageMedia key={a.index} messageId={m.id} index={a.index} kind={a.type} filename={a.filename}/>
                        : <span key={a.index} className="omni-muted">Adjunto · {a.type}</span>)}
                    <div className="omni-message-meta"><time>{clock(m.occurred_at)}</time>
                      {m.direction === 'outgoing' && <span title={labels[m.status] || m.status} aria-label={labels[m.status] || m.status}>
                        {m.status === 'failed' ? <AlertCircle size={14}/> :
                          m.status === 'read' || m.status === 'delivered' ? <CheckCheck size={14}/> :
                          m.status === 'sent' ? <Check size={14}/> : <Clock size={14}/>}</span>}
                    </div>
                  </article>
                  {canWrite && m.status !== 'deleted' && <MessageMenu
                    canForward={(m.body?.length ?? 0) <= 4000 && Boolean(m.body?.trim() || m.attachments?.length)
                      && (m.attachments ?? []).every(a=>['image','audio','video','file','sticker'].includes(a.type))}
                    onReply={()=>{
                      if (attachment || recording || converting || requestingMic) { setNotice('Terminá o quitá el adjunto antes de responder.'); return; }
                      setReplyTo(m); requestKey.current=null; composerRef.current?.focus({preventScroll:true});
                    }} onForward={()=>setForwardSource(m)}/>}
                  </div>
                </div>)}
                {!messages.length && <p className="omni-empty-small">No hay mensajes para mostrar.</p>}
              </div>
            </div>
            <div className="omni-compose-area">
          {suggestion?.status === 'ready' && suggestion.version === current?.version
            && !outbox.some(o => o.auto_suggestion_id === suggestion.id && ['pending','sending','retry','accepted','uncertain'].includes(o.status))
            && <div className="omni-suggestion">
            <h3 className="omni-suggestion-title"><Sparkles size={16}/> Respuesta sugerida</h3><p className="my-2 whitespace-pre-wrap text-sm">{suggestion.answer}</p>
            {suggestion.sources?.products?.map((p,i) => <div key={i} className="my-2 flex items-center gap-2 text-xs omni-muted">
              {p.imageUrl?.startsWith('https://') && <img src={p.imageUrl} alt="" referrerPolicy="no-referrer" className="h-12 w-12 rounded object-contain"/>}
              <span>{p.name}{p.price != null ? ` · $ ${p.price.toLocaleString('es-AR')}` : ''}</span>
            </div>)}
            {suggestion.sources?.documents?.map((d,i) => <p key={i} className="text-xs omni-muted">Fuente · {d.title}</p>)}
            <details className="my-2 text-xs omni-muted">
              <summary>¿Por qué respondió así?</summary>
              <p>Fuentes usadas al preparar esta sugerencia.</p>
              {suggestion.sources?.documents?.map((d,i) => <p key={i}>{d.title} · {d.section_path}
                {d.version_id ? ` · Versión ${d.version_id}` : ''}</p>)}
              {suggestion.sources?.skills?.map(t => <p key={t.revision}>Skill · {t.title} · Versión {t.version_id}</p>)}
              {suggestion.sources?.teaching_versions?.map(t => <p key={t.version_id}>Enseñanza · Versión {t.version_id}</p>)}
              {!suggestion.sources?.documents?.length && !suggestion.sources?.teaching_versions?.length && !suggestion.sources?.skills?.length && <p>Sin fuentes registradas.</p>}
            </details>
            {canWrite && <button className={btn} onClick={() => { setDraft(suggestion.answer || ''); requestKey.current = null; }}>Usar borrador</button>}
            {canWrite && <SuggestionFeedback key={suggestion.id} suggestionId={suggestion.id}/>}
          </div>}
          {suggestion && ['pending','processing'].includes(suggestion.status) && <p className="my-3 text-sm omni-muted">Sugerencia pendiente del AI Bridge.</p>}
          {suggestion?.status === 'failed' && suggestion.version === current?.version && <p role="status" className="my-3 text-sm omni-muted">La IA no pudo preparar una respuesta con la información disponible. Podés responder manualmente o esperar un mensaje nuevo.</p>}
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
                {attachment && <div className="omni-attachment-preview">
                  <AttachmentPreview file={attachment}/>
                  <div className="omni-attachment-info"><span>{attachment.name}</span>
                    {current?.channel === 'whatsapp' && attachment.name.toLowerCase().endsWith('.webp') &&
                      <label><input type="checkbox" checked={sticker} disabled={busy} onChange={e=>{setSticker(e.target.checked); mediaKey.current=crypto.randomUUID(); uploaded.current='';}}/> Enviar como sticker</label>}
                    {draft.trim() && <small>El texto queda como borrador para enviarlo por separado.</small>}
                  </div>
                  <button type="button" className="omni-icon-button" aria-label="Quitar adjunto" disabled={busy} onClick={clearAttachment}><X size={18}/></button>
                </div>}
                {recording && <div className="omni-recording" role="status"><i/> Grabando {Math.floor(recordSeconds/60)}:{String(recordSeconds%60).padStart(2,'0')}
                  <button type="button" className={btn} onClick={()=>stopRecording(true)}>Cancelar</button>
                  <button type="button" className={btn} onClick={()=>stopRecording()}>Finalizar</button>
                </div>}
                {micIssue && <div className="omni-mic-help" role="alert">
                  <div><strong>{micIssue === 'policy' ? 'El sitio está bloqueando el micrófono' :
                    micIssue === 'blocked' ? 'El micrófono está bloqueado' :
                    micIssue === 'missing' ? 'No se encontró un micrófono' :
                    micIssue === 'busy' ? 'No se pudo usar el micrófono' : 'No se pudo iniciar la grabación'}</strong>
                    <p>{micIssue === 'policy' ? 'Recargá RivaStock para aplicar los permisos actualizados. Si estás dentro de otra aplicación, abrilo en una pestaña del navegador.' :
                      micIssue === 'blocked' ? 'Abrí los permisos del sitio junto a la dirección del navegador y habilitá el micrófono. Revisá también los permisos del sistema.' :
                      micIssue === 'secure' ? 'Abrí RivaStock mediante una dirección HTTPS.' :
                      micIssue === 'unsupported' ? 'Este navegador no permite grabar aquí. Probá con el navegador actualizado o adjuntá un audio.' :
                      micIssue === 'missing' ? 'Conectá un micrófono y revisá la entrada de audio del dispositivo.' :
                      micIssue === 'busy' ? 'Revisá si otra aplicación está usando el micrófono y volvé a intentar.' :
                      'Revisá el micrófono y los permisos del navegador.'}</p>
                  </div>
                  <div className="omni-mic-help-actions">
                    {micIssue === 'policy' ? <button type="button" className="omni-button" onClick={()=>window.location.reload()}>Recargar</button> :
                      <button type="button" className="omni-button" disabled={requestingMic || busy} onClick={()=>void startRecording()}>Reintentar</button>}
                    {micIssue === 'policy' && window.self !== window.top && <a className="omni-button" href="/omnichannel" target="_blank" rel="noopener noreferrer">Abrir en otra pestaña</a>}
                    <button type="button" className="omni-icon-button" aria-label="Cerrar ayuda del micrófono" onClick={()=>setMicIssue(null)}><X size={16}/></button>
                  </div>
                </div>}
                {requestingMic && <p className="omni-muted" role="status">Esperando permiso del micrófono…</p>}
                {converting && <p className="omni-muted" role="status">Procesando audio…</p>}
                {replyTo && <div className="omni-reply-bar">
                  <div><strong>Respondiendo a {replyTo.direction === 'incoming' ? contactLabel(current!) : 'vos'}</strong>
                    <span>{messageSummary(replyTo.body,replyTo.attachments?.[0]?.type)}</span>
                    {(current?.channel !== 'whatsapp' || !/^wamid\.[a-zA-Z0-9_.:+/=-]{1,194}$/.test(replyTo.platform_message_id || replyTo.external_id)) &&
                      <small>El canal recibirá la cita como texto.</small>}</div>
                  <button type="button" className="omni-icon-button" aria-label="Cancelar respuesta" onClick={()=>{setReplyTo(null);requestKey.current=null;}}><X size={18}/></button>
                </div>}
                <form className="omni-composer" onSubmit={e => { e.preventDefault(); send(); }}>
                <input ref={fileRef} type="file" hidden onChange={e=>{ const file=e.target.files?.[0]; if(file) chooseFile(file); e.target.value=''; }}/>
                <button type="button" className="omni-icon-button" aria-label="Adjuntar archivo" title="Adjuntar archivo"
                  disabled={busy || recording || converting || requestingMic || !!replyTo || !current} onClick={()=>fileRef.current?.click()}><Paperclip size={20}/></button>
                <button type="button" className="omni-icon-button" aria-label={recording ? 'Detener grabación' : 'Grabar audio'}
                  title={recording ? 'Detener grabación' : 'Grabar audio'} disabled={busy || converting || requestingMic || !!attachment || !!replyTo || !current}
                  onClick={()=>recording ? stopRecording() : void startRecording()}>{recording ? <Square size={18}/> : <Mic size={20}/>}</button>
                <button type="button" className="omni-icon-button omni-emoji-toggle" aria-label="Elegir emoji"
                  aria-expanded={emojiOpen} onClick={() => setEmojiOpen(!emojiOpen)}><Smile size={20}/></button>
                <textarea ref={composerRef} aria-label="Escribir mensaje" placeholder="Escribí un mensaje…" rows={1} maxLength={4000} value={draft}
                  onChange={e => { setDraft(e.target.value); requestKey.current = null; }}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) send(); } }}/>
                <button type="submit" className="omni-send" aria-label="Enviar respuesta" disabled={busy || recording || converting || requestingMic || (!draft.trim() && !attachment)}><Send size={18}/></button>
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
              })}>{current?.control === 'suggest' ? 'Tomar control' : 'Habilitar IA'}</button>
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
          </aside>
        </>}
      </div>
    </div>
  </main>;
}
