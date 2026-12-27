import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal, Reply, Forward } from 'lucide-react';

export default function MessageMenu({onReply,onForward,canForward}:{
  onReply:()=>void; onForward:()=>void; canForward:boolean;
}) {
  const ref=useRef<HTMLDivElement>(null);
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    if (!open) return;
    const outside=(e:PointerEvent)=>{if (!ref.current?.contains(e.target as Node)) setOpen(false);};
    const escape=(e:KeyboardEvent)=>{if(e.key === 'Escape') {setOpen(false);ref.current?.querySelector('button')?.focus();}};
    document.addEventListener('pointerdown',outside); document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[open]);
  return <div ref={ref} className={'omni-message-actions' + (open ? ' is-open' : '')}>
    <button type="button" className="omni-message-menu-trigger" aria-label="Acciones del mensaje" aria-expanded={open}
      onClick={()=>setOpen(!open)}><MoreHorizontal size={18}/></button>
    {open && <div className="omni-message-menu">
      <button type="button" onClick={()=>{setOpen(false);onReply();}}><Reply size={16}/> Responder</button>
      <button type="button" disabled={!canForward} title={!canForward ? 'Este mensaje no se puede reenviar' : undefined}
        onClick={()=>{setOpen(false);onForward();}}><Forward size={16}/> Reenviar</button>
    </div>}
  </div>;
}
