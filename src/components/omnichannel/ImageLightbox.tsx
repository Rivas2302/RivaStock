import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Maximize2, Minus, Plus, X } from 'lucide-react';

type Props = { src: string; filename?: string; onClose: () => void };
const clamp = (n: number) => Math.min(4, Math.max(1, Math.round(n * 100) / 100));

export default function ImageLightbox({ src, filename, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x:number; y:number; left:number; top:number } | null>(null);
  const [zoom,setZoom] = useState(1);
  const [natural,setNatural] = useState({width:0,height:0});
  const [space,setSpace] = useState({width:0,height:0});

  useLayoutEffect(() => {
    const el=dialog.current;
    if (!el) return;
    const previous=document.activeElement as HTMLElement | null;
    const overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    el.showModal();
    close.current?.focus();
    return () => {
      if (el.open) el.close();
      document.body.style.overflow=overflow;
      if (previous?.isConnected) previous.focus({preventScroll:true});
    };
  },[]);
  useLayoutEffect(() => {
    const el=stage.current;
    if (!el) return;
    const measure=()=>setSpace({width:el.clientWidth,height:el.clientHeight});
    measure();
    const observer=typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener('resize',measure);
    return ()=>{ observer?.disconnect(); window.removeEventListener('resize',measure); };
  },[]);
  useEffect(() => {
    const el=stage.current;
    if (!el) return;
    const wheel=(e:WheelEvent)=>{
      e.preventDefault();
      if (e.deltaY) setZoom(z=>clamp(z + (e.deltaY < 0 ? .25 : -.25)));
    };
    el.addEventListener('wheel',wheel,{passive:false});
    return ()=>el.removeEventListener('wheel',wheel);
  },[]);
  useLayoutEffect(() => {
    const el=stage.current;
    if (el) {
      el.scrollLeft=(el.scrollWidth-el.clientWidth)/2;
      el.scrollTop=(el.scrollHeight-el.clientHeight)/2;
    }
    drag.current=null;
  },[zoom,space,natural]);
  const fit=natural.width && natural.height && space.width && space.height
    ? Math.min((space.width-24)/natural.width,(space.height-24)/natural.height,2) : 0;
  const width=fit > 0 ? natural.width*fit*zoom : undefined;
  const height=fit > 0 ? natural.height*fit*zoom : undefined;

  return createPortal(
    <dialog ref={dialog} className="omni-image-dialog" aria-label="Visor de imagen"
      onCancel={e=>{e.preventDefault(); onClose();}}
      onKeyDown={e=>{
        if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(z=>clamp(z+.25)); }
        if (e.key === '-') { e.preventDefault(); setZoom(z=>clamp(z-.25)); }
        if (e.key === '0') { e.preventDefault(); setZoom(1); }
      }}>
      <header className="omni-image-toolbar">
        <strong>Imagen</strong>
        <div className="omni-image-tools">
          <button type="button" aria-label="Alejar" title="Alejar" disabled={zoom <= 1} onClick={()=>setZoom(z=>clamp(z-.25))}><Minus size={20}/></button>
          <span aria-live="polite">{Math.round(zoom*100)}%</span>
          <button type="button" aria-label="Acercar" title="Acercar" disabled={zoom >= 4} onClick={()=>setZoom(z=>clamp(z+.25))}><Plus size={20}/></button>
          <button type="button" aria-label="Ajustar a pantalla" title="Ajustar a pantalla" onClick={()=>setZoom(1)}><Maximize2 size={18}/></button>
          <a href={src} download={filename || 'imagen'} aria-label="Descargar imagen" title="Descargar imagen"><Download size={18}/></a>
          <button ref={close} type="button" aria-label="Cerrar visor" title="Cerrar (Esc)" onClick={onClose}><X size={22}/></button>
        </div>
      </header>
      <div ref={stage} className={'omni-image-stage' + (zoom > 1 ? ' is-zoomed' : '')}
        onPointerDown={e=>{
          if (zoom <= 1 || e.pointerType !== 'mouse' || e.button !== 0) return;
          drag.current={x:e.clientX,y:e.clientY,left:e.currentTarget.scrollLeft,top:e.currentTarget.scrollTop};
          e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault();
        }}
        onPointerMove={e=>{
          const d=drag.current;
          if (d) { e.currentTarget.scrollLeft=d.left-(e.clientX-d.x); e.currentTarget.scrollTop=d.top-(e.clientY-d.y); }
        }}
        onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}>
        <div className="omni-image-stage-inner">
          <img src={src} alt="Imagen ampliada" draggable={false}
            style={width && height ? {width,height} : undefined}
            onLoad={e=>setNatural({width:e.currentTarget.naturalWidth,height:e.currentTarget.naturalHeight})}
            onDoubleClick={()=>setZoom(z=>z === 1 ? 2 : 1)}/>
        </div>
      </div>
    </dialog>,document.body);
}
