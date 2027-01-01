import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { rpc } from '../../lib/omnichannel/api';

type Mode = 'offer' | 'list' | 'personalized';
type Profile = { mode: Mode; instructions: string; revision: number };
const modes: Array<{value: Mode; title: string; description: string}> = [
  {value:'offer',title:'Ofrecer fotos y precios',description:'Pregunta antes de mostrar opciones cuando hay fotos disponibles.'},
  {value:'list',title:'Mostrar opciones directamente',description:'Presenta las opciones disponibles sin pedir permiso para listarlas.'},
  {value:'personalized',title:'Personalizado por la IA',description:'Luna decide cómo responder según tus instrucciones y las enseñanzas vigentes.'},
];
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';

export default function AttentionResponseProfile() {
  const [saved,setSaved]=useState<Profile|null>(null);
  const [mode,setMode]=useState<Mode>('personalized');
  const [instructions,setInstructions]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const apply=useCallback((p:Profile)=>{
    if (!p || !modes.some(m=>m.value===p.mode) || typeof p.instructions!=='string'
      || !Number.isSafeInteger(p.revision) || p.revision<0) {
      throw new Error('La configuración recibida no es válida. Recargá para volver a intentar.');
    }
    setSaved(p);setMode(p.mode);setInstructions(p.instructions);
  },[]);
  const load=useCallback(async()=>{
    setBusy(true);
    try { apply(await rpc<Profile>('ai_attention_response_profile_manage',{p_action:'get'})); }
    catch(e) { setNotice(e instanceof Error?e.message:'No se pudo cargar la configuración.'); }
    finally {setBusy(false);}
  },[apply]);
  useEffect(()=>{void load();},[load]);
  const changed=!!saved&&(mode!==saved.mode||instructions.trim()!==saved.instructions);
  async function save() {
    if (!saved || busy || !changed) return;
    setBusy(true);setNotice('');
    try {
      apply(await rpc<Profile>('ai_attention_response_profile_manage',{
        p_action:'save',p_mode:mode,p_instructions:instructions,p_expected_revision:saved.revision,
      }));
      setNotice('Configuración guardada. Las respuestas pendientes anteriores se invalidaron.');
    } catch(e) {setNotice(e instanceof Error?e.message:'No se pudo guardar. Recargá para revisar los cambios.');}
    finally {setBusy(false);}
  }
  return <section className="space-y-4 rounded-xl border border-[var(--line)] p-4">
    <div><h3 className="font-semibold">Cómo responde tu IA</h3>
      <p className="mt-1 text-sm text-[var(--ink-muted)]">Elegí cómo presentar productos y escribí las indicaciones de atención con tus propias palabras.</p></div>
    <fieldset className="space-y-2" disabled={busy||!saved}>
      <legend className="mb-2 text-sm font-semibold">Al explorar productos</legend>
      {modes.map(m=><label key={m.value} className="flex items-start gap-3 rounded-lg border border-[var(--line)] p-3">
        <input className="mt-1" type="radio" name="response-mode" checked={mode===m.value} onChange={()=>setMode(m.value)}/>
        <span><span className="block text-sm font-medium">{m.title}</span><span className="block text-xs text-[var(--ink-muted)]">{m.description}</span></span>
      </label>)}
    </fieldset>
    <label className="block space-y-2 text-sm">
      <span className="font-semibold">Instrucciones del negocio</span>
      <textarea className="w-full rounded-lg border border-[var(--line)] bg-transparent p-3" rows={5} maxLength={4000}
        disabled={busy||!saved} value={instructions} onChange={e=>setInstructions(e.target.value)}
        placeholder="Ejemplo: Hablá de vos. Si preguntan por auriculares, ofrecé comparar dos modelos. Usá mensajes cortos."/>
      <span className="block text-xs text-[var(--ink-muted)]">Para decidir libremente el formato con estas instrucciones, elegí Personalizado por la IA. Los precios, permisos y datos del negocio siguen verificándose.</span>
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button+' bg-[var(--action-bg)] text-[var(--action-ink)]'} disabled={busy||!changed} onClick={()=>void save()}>Guardar configuración</button>
      <button type="button" className={button} disabled={busy} onClick={()=>{setNotice('');void load();}}>Recargar</button>
      <Link className="text-sm text-[var(--brand)]" to="/ia/conocimientos/probar">Probar conversación</Link>
    </div>
    {notice&&<p role="status" className="text-sm">{notice}</p>}
  </section>;
}
