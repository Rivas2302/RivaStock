import { useEffect, useRef, useState } from 'react';
import { Forward, Search, X } from 'lucide-react';
import { channelAction, channelNames, contactLabel, rpc, type Conversation, type Message } from '../../lib/omnichannel/api';

export default function ForwardDialog({source,onClose,onQueued}:{source:Message;onClose:()=>void;onQueued:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null), request=useRef(crypto.randomUUID());
  const [query,setQuery]=useState(''), [rows,setRows]=useState<Conversation[]>([]), [selected,setSelected]=useState('');
  const [loading,setLoading]=useState(true), [busy,setBusy]=useState(false), [error,setError]=useState('');
  const [offset,setOffset]=useState(0), [more,setMore]=useState(false);
  useEffect(()=>{ const el=dialog.current; el?.showModal(); return ()=>{el?.close();}; },[]);
  useEffect(()=>{
    let active=true;
    const timer=window.setTimeout(()=>{
      setLoading(true);
      void rpc<Conversation[]>('omni_conversation_list',{p_channel:null,p_control:null,p_query:query.trim(),p_offset:offset})
        .then(data=>{if(active){setRows(data.slice(0,50));setMore(data.length > 50);}})
        .catch(()=>{if(active){setRows([]);setError('No se pudieron cargar las conversaciones.');}})
        .finally(()=>{if(active)setLoading(false);});
    },200);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[query,offset]);
  async function submit() {
    if (!selected || busy) return;
    setBusy(true);setError('');
    try { await channelAction('forward',{source:source.id,destination:selected,key:request.current});onQueued(); }
    catch(e) {setError(e instanceof Error ? e.message : 'No se pudo reenviar.');}
    finally {setBusy(false);}
  }
  return <dialog ref={dialog} className="omni-forward-dialog" aria-labelledby="omni-forward-title"
    onCancel={e=>{e.preventDefault();if(!busy)onClose();}}>
    <div className="omni-forward-head"><h2 id="omni-forward-title">Reenviar mensaje</h2>
      <button type="button" className="omni-icon-button" aria-label="Cerrar" disabled={busy} onClick={onClose}><X size={20}/></button></div>
    <p className="omni-forward-excerpt">{source.body?.slice(0,180) || 'Mensaje con adjunto'}</p>
    <label className="omni-search"><Search size={17}/><input autoFocus placeholder="Buscar conversación" value={query} maxLength={100}
      onChange={e=>{setQuery(e.target.value);setOffset(0);setSelected('');request.current=crypto.randomUUID();setError('');}}/></label>
    <div className="omni-forward-list" aria-label="Destino del reenvío">
      {loading && <p role="status">Cargando…</p>}
      {!loading && !rows.length && <p>No hay conversaciones para mostrar.</p>}
      {rows.map(c=><button type="button" key={c.id} className={selected === c.id ? 'is-selected' : ''} aria-pressed={selected === c.id}
        disabled={busy} onClick={()=>{if(selected !== c.id) request.current=crypto.randomUUID();setSelected(c.id);setError('');}}>
        <strong>{contactLabel(c)}</strong><span>{channelNames[c.channel]}</span>
      </button>)}
    </div>
    <div className="omni-forward-pages">
      {offset > 0 && <button type="button" className="omni-button" onClick={()=>setOffset(Math.max(0,offset-50))}>Anterior</button>}
      {more && <button type="button" className="omni-button" onClick={()=>setOffset(offset+50)}>Siguiente</button>}
    </div>
    {error && <p className="omni-warning" role="alert">{error}</p>}
    <div className="omni-forward-footer"><button type="button" className="omni-button" disabled={busy} onClick={onClose}>Cancelar</button>
      <button type="button" className="omni-send" disabled={!selected || busy} onClick={()=>void submit()}><Forward size={16}/> {busy ? 'Reenviando…' : 'Reenviar'}</button></div>
  </dialog>;
}
