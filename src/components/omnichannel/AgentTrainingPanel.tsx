import { useEffect, useState } from 'react';
import { BookOpen, Plus, Save, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { rpc } from '../../lib/omnichannel/api';
import AIChangeReview from '../ai/AIChangeReview';
import { Link } from 'react-router-dom';

type FAQ = { question: string; answer: string };
type TextModel = 'qwen-0.6b' | 'qwen-1.7b' | 'codex-luna' | 'codex-sol' | 'codex-astra';
type Config = { textModel: TextModel; photoBatchSize: number; multimedia: boolean; fullStock: boolean; shareImages: boolean; greeting: string; fallback: string; faq: FAQ[] };
const defaults: Config = {
  textModel: 'codex-luna', photoBatchSize: 8, multimedia: false, fullStock: false, shareImages: false, greeting: '¡Hola! ¿En qué te puedo ayudar?',
  fallback: '¿Podés contarme un poco más sobre lo que necesitás?', faq: [],
};
const field = 'w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface-raised)] px-3 py-2 text-sm text-[var(--ink)]';
const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-raised)] px-3 py-2 text-sm font-semibold text-[var(--ink)] disabled:opacity-50';

export default function AgentTrainingPanel() {
  const [config,setConfig]=useState<Config>(defaults);
  const [savedModel,setSavedModel]=useState<TextModel>(defaults.textModel);
  const [pendingModel,setPendingModel]=useState<TextModel|null>(null);
  const [loaded,setLoaded]=useState(false), [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(''), [question,setQuestion]=useState(''), [preview,setPreview]=useState('');
  const [dirty,setDirty]=useState(false);
  useEffect(()=>{
    let active=true;
    void supabase.from('omni_settings').select('agent_text_model,agent_photo_batch_size,agent_multimedia_enabled,agent_full_stock,agent_share_images,agent_greeting,agent_fallback,agent_faq')
      .maybeSingle().then(({data,error})=>{
        if (!active) return;
        if (error) { setNotice('No se pudo cargar la configuración.'); return; }
        if (data) setSavedModel(data.agent_text_model==='qwen-1.7b'||data.agent_text_model==='codex-luna'||data.agent_text_model==='codex-sol'||data.agent_text_model==='codex-astra' ? data.agent_text_model : 'qwen-0.6b');
        if (data) setConfig({textModel:data.agent_text_model==='qwen-1.7b'||data.agent_text_model==='codex-luna'||data.agent_text_model==='codex-sol'||data.agent_text_model==='codex-astra' ? data.agent_text_model : 'qwen-0.6b',photoBatchSize:data.agent_photo_batch_size ?? 8,multimedia:data.agent_multimedia_enabled===true,fullStock:data.agent_full_stock===true,shareImages:data.agent_share_images===true,
          greeting:data.agent_greeting ?? defaults.greeting,fallback:data.agent_fallback ?? defaults.fallback,
          faq:Array.isArray(data.agent_faq) ? data.agent_faq as FAQ[] : []});
        setLoaded(true);
      });
    return ()=>{active=false;};
  },[]);
  function update(patch: Partial<Config>) { setConfig(old=>({...old,...patch})); setDirty(true); setNotice(''); setPreview(''); }
  function changeFaq(index:number,patch:Partial<FAQ>) {
    update({faq:config.faq.map((f,i)=>i===index ? {...f,...patch} : f)});
  }
  async function save() {
    setBusy(true); setNotice('');
    try {
      await rpc('omni_agent_settings',{p_config:{...config,textModel:savedModel}});
      setDirty(false);setNotice('Entrenamiento guardado.');
      if(config.textModel!==savedModel)setPendingModel(config.textModel);
    }
    catch { setNotice('No se pudo guardar. Revisá que todas las preguntas y respuestas estén completas.'); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true); setPreview('');
    try {
      const result=await rpc<{answer:string|null}>('omni_agent_preview',{p_question:question});
      setPreview(result.answer ?? 'No hay una respuesta directa guardada. El agente intentará consultar sus conocimientos.');
    } catch { setPreview('No se pudo probar la respuesta.'); }
    finally { setBusy(false); }
  }
  return <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-5" aria-labelledby="agent-training-title">
    <div className="flex items-start gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><BookOpen size={20}/></span>
      <div><h3 id="agent-training-title" className="font-semibold">Entrenar la IA de la bandeja</h3>
        <p className="mt-1 text-sm text-[var(--ink-muted)]">Definí cómo saluda, qué hace si no sabe y cómo responde las preguntas frecuentes.</p></div>
    </div>
    <Link to="/ia/conocimientos/ensenar" className="inline-flex rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold">Abrir Enseñar en Conocimientos</Link>
    <fieldset disabled={!loaded || busy || !!pendingModel} className="space-y-4">
      <label className="block space-y-1 text-sm">
        <span className="font-semibold">Modelo de respuestas</span>
        <select className={field} value={config.textModel} onChange={e=>update({textModel:e.target.value as TextModel})}>
          <option value="codex-luna">GPT-6 Luna · Muy alta</option>
          <option value="codex-sol">GPT-6.1 Sol · Codex</option>
          <option value="codex-astra">GPT-6 Astra · Codex</option>
          <option value="qwen-0.6b">Qwen3 0.6B · Local, rápido</option>
          <option value="qwen-1.7b">Qwen3 1.7B · Local, mayor capacidad</option>
        </select>
        <span className="block text-[var(--ink-muted)]">Codex usa la cuenta que inició sesión en el Bridge y consume su cuota. Las respuestas de Codex usan razonamiento muy alto. Las consultas directas de stock responden con datos actuales sin generar texto con el modelo. Qwen se ejecuta localmente y Qwen3 1.7B requiere una descarga inicial de aproximadamente 2,15 GB.</span>
      </label>
      <p className="text-sm text-[var(--ink-muted)]">La IA usa los mensajes recientes de cada conversación para interpretar referencias y continuar búsquedas.</p>
      <label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 accent-[var(--brand)]" checked={config.fullStock}
        onChange={e=>update({fullStock:e.target.checked, ...(!e.target.checked ? {shareImages:false} : {})})}/>
        <span><span className="block font-semibold">Consultar todo el stock disponible</span><span className="text-[var(--ink-muted)]">Incluye productos aunque no estén publicados en el catálogo. Comparte nombre, precio y disponibilidad.</span></span></label>
      <label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 accent-[var(--brand)]" checked={config.shareImages}
        disabled={!config.fullStock} onChange={e=>update({shareImages:e.target.checked})}/>
        <span><span className="block font-semibold">Enviar fotos de productos</span><span className="text-[var(--ink-muted)]">Envía fotos públicas con nombre y precio en tandas. El cliente puede pedir más opciones.</span></span></label>
      <label className="block space-y-1 text-sm">
        <span className="font-semibold">Productos por tanda</span>
        <select className={field} value={config.photoBatchSize} disabled={!config.shareImages}
          onChange={e=>update({photoBatchSize:Number(e.target.value)})}>
          {Array.from({length:12},(_,i)=>i+1).map(n=><option key={n} value={n}>{n} {n===1?'producto':'productos'}</option>)}
        </select>
        <span className="text-[var(--ink-muted)]">Cuando quedan opciones, el cliente puede escribir «más» para ver la siguiente tanda sin repetir.</span>
      </label>
      <label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 accent-[var(--brand)]" checked={config.multimedia}
        onChange={e=>update({multimedia:e.target.checked})}/>
        <span><span className="block font-semibold">Interpretar audios, fotos y videos</span><span className="text-[var(--ink-muted)]">El Bridge descarga modelos locales al activarlo. Los videos se analizan mediante hasta tres fotogramas y los primeros 30 segundos de audio.</span></span></label>
      <label className="block space-y-1 text-sm"><span className="font-semibold">Saludo</span>
        <textarea className={field} rows={2} maxLength={300} value={config.greeting} onChange={e=>update({greeting:e.target.value})}/></label>
      <label className="block space-y-1 text-sm"><span className="font-semibold">Cuando falta información</span>
        <textarea className={field} rows={2} maxLength={300} value={config.fallback} onChange={e=>update({fallback:e.target.value})}/></label>
      <div className="space-y-3">
        <h4 className="text-sm font-semibold">Preguntas frecuentes</h4>
        <p className="text-sm text-[var(--ink-muted)]">Agregá preguntas tal como las escribiría un cliente y la respuesta que querés enviar.</p>
        {config.faq.map((f,i)=><div key={i} className="space-y-2 rounded-xl border border-[var(--line)] p-3">
          <label className="block space-y-1 text-sm"><span>Pregunta</span><input className={field} maxLength={200} value={f.question}
            placeholder="¿Hacen envíos?" onChange={e=>changeFaq(i,{question:e.target.value})}/></label>
          <label className="block space-y-1 text-sm"><span>Respuesta</span><textarea className={field} rows={2} maxLength={800} value={f.answer}
            placeholder="Sí, hacemos envíos..." onChange={e=>changeFaq(i,{answer:e.target.value})}/></label>
          <button type="button" className={button} onClick={()=>update({faq:config.faq.filter((_,j)=>i!==j)})}><Trash2 size={15}/> Quitar</button>
        </div>)}
        <button type="button" className={button} disabled={config.faq.length>=40} onClick={()=>update({faq:[...config.faq,{question:'',answer:''}]})}><Plus size={16}/> Agregar pregunta</button>
      </div>
      <button type="button" className={button} disabled={!dirty} onClick={()=>void save()}><Save size={16}/> Guardar entrenamiento</button>
    </fieldset>
    {pendingModel&&<AIChangeReview kind="model" payload={{model:pendingModel}} onCancel={()=>{
      setPendingModel(null);setConfig(old=>({...old,textModel:savedModel}));
    }} onApplied={()=>{
      setSavedModel(pendingModel);setPendingModel(null);setNotice('Modelo probado y activado.');
    }}/>}
    {notice && <p role="status" className="text-sm text-[var(--ink-muted)]">{notice}</p>}
    <div className="space-y-2 border-t border-[var(--line)] pt-4">
      <h4 className="text-sm font-semibold">Probar respuestas directas de FAQ y stock</h4>
      <p className="text-sm text-[var(--ink-muted)]">Esta consulta revisa las respuestas directas guardadas. Para conversar con Luna usá el chat de entrenamiento. No se envían mensajes a clientes.</p>
      <input className={field} value={question} maxLength={1500} placeholder="¿Tenés joystick PS3?" onChange={e=>setQuestion(e.target.value)}/>
      <button type="button" className={button} disabled={!loaded || busy || dirty || question.trim().length<2} onClick={()=>void test()}>Probar</button>
      {preview && <p role="status" className="whitespace-pre-wrap rounded-lg bg-[var(--surface-muted)] p-3 text-sm">{preview}</p>}
    </div>
  </section>;
}
