import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { AlertCircle, Download, Pause, Play, RotateCw, Volume2 } from 'lucide-react';
import { loadMedia } from '../../lib/omnichannel/api';
import { playableWav } from '../../lib/omnichannel/audioPlayback';

function clock(seconds:number) {
  const n=Number.isFinite(seconds) ? Math.max(0,Math.floor(seconds)) : 0;
  return Math.floor(n/60) + ':' + String(n%60).padStart(2,'0');
}
function MessageAudio({messageId,index,filename}:{messageId:string;index:number;filename?:string}) {
  const host=useRef<HTMLDivElement>(null), audio=useRef<HTMLAudioElement>(null);
  const original=useRef<Blob|null>(null), urls=useRef<string[]>([]), converting=useRef(false), alive=useRef(true);
  const [visible,setVisible]=useState(false), [attempt,setAttempt]=useState(0);
  const [url,setUrl]=useState(''), [download,setDownload]=useState(''), [error,setError]=useState('');
  const [ready,setReady]=useState(false), [playing,setPlaying]=useState(false), [duration,setDuration]=useState(0);
  const [position,setPosition]=useState(0), [speed,setSpeed]=useState(1);
  const triedFallback=useRef(false), generation=useRef(0);
  const stallTimer=useRef<number | null>(null);
  const resume=useRef<{time:number;play:boolean} | null>(null);
  const [buffering,setBuffering]=useState(false);
  function clearStall() {
    if (stallTimer.current !== null) { window.clearTimeout(stallTimer.current); stallTimer.current=null; }
  }
  useEffect(()=>{ alive.current=true; return ()=>{alive.current=false;}; },[]);
  useEffect(()=>{
    const el=host.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {setVisible(true); return;}
    const observer=new IntersectionObserver(entries=>{
      if (entries.some(e=>e.isIntersecting)) {setVisible(true);observer.disconnect();}
    },{rootMargin:'200px'});
    observer.observe(el); return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    if (!visible) return;
    let active=true; generation.current++;
    const local:string[]=[];
    urls.current=local; original.current=null; triedFallback.current=false; converting.current=false;
    setError(''); setReady(false); setPlaying(false); setBuffering(false); setPosition(0); setDuration(0); setUrl(''); setDownload('');
    resume.current=null; clearStall();
    void loadMedia(messageId,index).then(blob=>{
      if (!active) return;
      if (!blob.type.startsWith('audio/')) throw new Error('audio');
      original.current=blob;
      const src=URL.createObjectURL(blob); local.push(src); setDownload(src); setUrl(src);
    }).catch(()=>{if(active) setError('No se pudo cargar el audio.');});
    return ()=>{active=false; generation.current++; clearStall(); local.forEach(src=>URL.revokeObjectURL(src));};
  },[visible,messageId,index,attempt]);
  async function recover() {
    if (!original.current || converting.current) return;
    if (triedFallback.current) { setError('Este formato no se puede reproducir en el navegador.'); return; }
    const gen=generation.current;
    const el=audio.current;
    resume.current=el ? {time:el.currentTime || 0,play:!el.paused && !el.ended} : null;
    clearStall(); triedFallback.current=true; converting.current=true; setReady(false); setPlaying(false);
    try {
      const blob=await playableWav(original.current);
      if (!alive.current || gen !== generation.current) return;
      const src=URL.createObjectURL(blob); urls.current.push(src); setUrl(src);
    } catch { if(alive.current && gen === generation.current) {
      setBuffering(false); setError('Este formato no se puede reproducir en el navegador.');
    } }
    finally {if(gen === generation.current) converting.current=false;}
  }
  useEffect(()=>{
    const pauseOther=(e:Event)=>{ if ((e as CustomEvent).detail !== audio.current) audio.current?.pause(); };
    window.addEventListener('omni-audio-play',pauseOther);
    return ()=>window.removeEventListener('omni-audio-play',pauseOther);
  },[]);
  function handleWaiting() {
    const el=audio.current;
    if (!el || el.paused || el.ended) return;
    setBuffering(true); clearStall();
    stallTimer.current=window.setTimeout(()=>{ stallTimer.current=null; void recover(); },1800);
  }
  function handlePlaying() { clearStall(); setBuffering(false); }
  async function toggle() {
    const el=audio.current;
    if (!el) return;
    if (!el.paused) {el.pause(); return;}
    try {el.playbackRate=speed; el.preservesPitch=true; await el.play(); setError('');}
    catch {setError('No se pudo iniciar la reproducción. Volvé a presionar reproducir.');}
  }
  function changeSpeed() {
    const next=speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
    setSpeed(next); if(audio.current) audio.current.playbackRate=next;
  }
  return <div ref={host} className="omni-audio-card">
    {url && <audio ref={audio} src={url} preload="auto"
      onLoadedMetadata={e=>{
        const el=e.currentTarget, d=el.duration;
        if (!Number.isFinite(d) || d <= 0) { void recover(); return; }
        setDuration(d); setReady(true); el.playbackRate=speed; el.preservesPitch=true;
        const pending=resume.current; resume.current=null;
        if (pending) {
          el.currentTime=Math.min(pending.time,d); setPosition(el.currentTime);
          if (pending.play) void el.play().catch(()=>{setBuffering(false);setPlaying(false);});
          else setBuffering(false);
        }
      }}
      onCanPlay={()=>setReady(true)} onPlaying={handlePlaying} onWaiting={handleWaiting} onStalled={handleWaiting}
      onTimeUpdate={e=>{setPosition(e.currentTarget.currentTime); if (buffering) handlePlaying();}}
      onPlay={e=>{setPlaying(true);window.dispatchEvent(new CustomEvent('omni-audio-play',{detail:e.currentTarget}));}}
      onPause={()=>{clearStall();setPlaying(false);setBuffering(false);}}
      onEnded={()=>{clearStall();setPlaying(false);setBuffering(false);setPosition(0); if(audio.current) audio.current.currentTime=0;}}
      onError={()=>void recover()}/>}
    <div className="omni-audio-controls">
      <button type="button" className="omni-audio-play" aria-label={playing ? 'Pausar audio' : 'Reproducir audio'}
        disabled={!ready || !!error} onClick={()=>void toggle()}>{playing ? <Pause size={18}/> : <Play size={18}/>}</button>
      <div className="omni-audio-progress">
        <input type="range" min={0} max={duration || 1} step={.1} value={Math.min(position,duration || 0)}
          aria-label="Posición del audio" disabled={!ready || !duration}
          style={{'--audio-progress':(duration ? position/duration*100 : 0) + '%'} as CSSProperties}
          onChange={e=>{const n=Number(e.target.value); if(audio.current) audio.current.currentTime=n; setPosition(n);}}/>
        <span>{buffering ? 'Recuperando audio…' : ready ? clock(position) + ' / ' + clock(duration) : error ? 'Audio no disponible' : 'Cargando audio…'}</span>
      </div>
      <button type="button" className="omni-audio-speed" aria-label={'Velocidad ' + speed + 'x'} title="Cambiar velocidad"
        disabled={!ready} onClick={changeSpeed}>{speed}×</button>
    </div>
    {error && <div className="omni-audio-error"><AlertCircle size={15}/> <span>{error}</span>
      <button type="button" aria-label="Reintentar audio" onClick={()=>setAttempt(n=>n+1)}><RotateCw size={15}/></button>
    </div>}
    {download && error && <a href={download} download={filename || 'audio'} className="omni-audio-download"><Download size={14}/> Descargar audio</a>}
    {!url && !error && <span className="omni-audio-indicator" aria-hidden="true"><Volume2 size={14}/></span>}
  </div>;
}
export default memo(MessageAudio);
