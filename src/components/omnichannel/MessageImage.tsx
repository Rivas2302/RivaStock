import { memo, useEffect, useRef, useState } from 'react';
import { AlertCircle, Image as ImageIcon, Maximize2, RotateCw } from 'lucide-react';
import { loadMedia } from '../../lib/omnichannel/api';
import ImageLightbox from './ImageLightbox';

type Props = { messageId:string; index:number; filename?:string; sticker?:boolean };

function MessageImage({messageId,index,filename,sticker=false}: Props) {
  const host=useRef<HTMLDivElement>(null);
  const [visible,setVisible]=useState(false);
  const [url,setUrl]=useState('');
  const [error,setError]=useState(false);
  const [attempt,setAttempt]=useState(0);
  const [open,setOpen]=useState(false);

  useEffect(()=>{
    const el=host.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer=new IntersectionObserver(entries=>{
      if (entries.some(e=>e.isIntersecting)) { setVisible(true); observer.disconnect(); }
    },{rootMargin:'200px'});
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    if (!visible) return;
    let active=true, objectUrl='';
    setError(false); setUrl(''); setOpen(false);
    void loadMedia(messageId,index).then(blob=>{
      if (!blob.type.startsWith('image/')) throw new Error('image');
      if (!active) return;
      objectUrl=URL.createObjectURL(blob); setUrl(objectUrl);
    }).catch(()=>{if (active) setError(true);});
    return ()=>{ active=false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  },[visible,messageId,index,attempt]);
  return <div ref={host} className={'omni-message-image' + (sticker ? ' is-sticker' : '')}>
    {url ? <>
      <button type="button" className="omni-image-trigger" aria-label={sticker ? 'Ampliar sticker' : 'Ampliar imagen'}
        onClick={()=>setOpen(true)}>
        <img src={url} alt={sticker ? 'Sticker' : 'Imagen del mensaje'} onError={()=>{setUrl('');setError(true);}}/>
        <span className="omni-image-expand" aria-hidden="true"><Maximize2 size={16}/></span>
      </button>
      {open && <ImageLightbox src={url} filename={filename} onClose={()=>setOpen(false)}/>}
    </> : error ?
      <button type="button" className="omni-image-retry" onClick={()=>setAttempt(n=>n+1)}>
        <AlertCircle size={16}/> No se pudo cargar · <RotateCw size={14}/> Reintentar
      </button> :
      <div className="omni-image-placeholder" role="status"><ImageIcon size={20}/> Cargando imagen…</div>}
  </div>;
}

export default memo(MessageImage);
