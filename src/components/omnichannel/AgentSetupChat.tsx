import { useState } from 'react';
import { advanceAgentSetup, agentAreas, initialAgentSetup, type AgentArea } from '../../lib/agentSetup';

const prompts={name:'¿Cómo querés llamar al agente?',goal:'¿Qué tareas querés que haga y cómo debería responder?',
  area:'¿En qué área va a trabajar?',review:'Revisá el resumen y pasalo al formulario para elegir sus herramientas.'};
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';

export default function AgentSetupChat({onPrepare}:{onPrepare:(data:{name:string;goal:string;destination:AgentArea})=>boolean}) {
  const [state,setState]=useState(initialAgentSetup);
  const [messages,setMessages]=useState<Array<{role:'assistant'|'owner';text:string}>>([
    {role:'assistant',text:prompts.name},
  ]);
  const [input,setInput]=useState('');
  const [error,setError]=useState('');
  function advance(text:string) {
    const next=advanceAgentSetup(state,text);
    if(!next){setError(state.step==='area'?'Elegí una de las áreas disponibles.':'Revisá la longitud del mensaje.');return;}
    setState(next);setInput('');setError('');
    setMessages(m=>[...m,{role:'owner',text:text.trim()},{role:'assistant',text:prompts[next.step]}]);
  }
  function reset(){setState(initialAgentSetup);setMessages([{role:'assistant',text:prompts.name}]);setInput('');setError('');}
  return <section className="space-y-3 rounded-xl border border-[var(--line)] p-4">
    <h3 className="font-semibold">Crear agente por conversación</h3>
    <div role="log" aria-label="Conversación de configuración" className="space-y-2">
      {messages.map((m,i)=><p key={i} className={m.role==='owner'?'ml-6 rounded-lg bg-[var(--brand-soft)] p-2 text-sm':'mr-6 rounded-lg bg-[var(--surface-muted)] p-2 text-sm'}>{m.text}</p>)}
    </div>
    {state.step==='area' && <div className="flex flex-wrap gap-2">{agentAreas.map(([key,label])=>
      <button key={key} className={button} onClick={()=>advance(label)}>{label}</button>)}</div>}
    {state.step!=='review' ? <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();advance(input);}}>
      <input aria-label="Respuesta para crear agente" className="min-w-0 flex-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2"
        value={input} maxLength={state.step==='name'?80:1200} onChange={e=>setInput(e.target.value)}/>
      <button className={button} disabled={!input.trim()}>Responder</button>
    </form> : <div className="space-y-2 text-sm">
      <p>{state.name} · {agentAreas.find(([key])=>key===state.area)?.[1]}</p><p className="whitespace-pre-wrap">{state.goal}</p>
      <button className={button} onClick={()=>{if(state.area && onPrepare({name:state.name,goal:state.goal,destination:state.area}))reset();}}>
        Llevar al formulario
      </button>
    </div>}
    <button className={button} onClick={reset}>Empezar de nuevo</button>
    {error && <p role="alert" className="text-sm">{error}</p>}
  </section>;
}
