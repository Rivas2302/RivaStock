import { useCallback, useEffect, useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';
import { agentAreas } from '../../lib/agentSetup';
import AgentSetupChat from './AgentSetupChat';

export type AgentProfile = { id:string; name:string; goal:string; destination:string; tools:string[];
  model:string; effort:string; status:'draft'|'active'|'paused'|'archived'; revision:number; action_keys?:string[] };
type Capability={name:string;description:string;module:string|null;risk:string};
type Registry={profiles:AgentProfile[];capabilities:Capability[]};
type Delegation={caller_id:string;target_id:string};
const blank={name:'',goal:'',destination:'ventas',tools:[] as string[],model:'gpt-6-luna',effort:'xhigh'};
const destinations=agentAreas;
const statuses={draft:'Borrador',active:'Activo',paused:'Pausado',archived:'Archivado'};
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const field='block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm';

export default function InternalAgents() {
  const [registry,setRegistry]=useState<Registry>({profiles:[],capabilities:[]});
  const [form,setForm]=useState(blank);
  const [editing,setEditing]=useState<AgentProfile|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [scope,setScope]=useState<AgentProfile|null>(null);
  const [actions,setActions]=useState<string[]>([]);
  const [delegations,setDelegations]=useState<Delegation[]>([]);
  const [delegateScope,setDelegateScope]=useState<AgentProfile|null>(null);
  const [targets,setTargets]=useState<string[]>([]);
  const load=useCallback(async()=>{
    const [profiles,scopes]=await Promise.all([rpc<Registry>('ai_agent_profile_manage',{p_action:'list'}),rpc<Delegation[]>('ai_agent_delegation_manage',{})]);
    setRegistry(profiles);setDelegations(scopes);
  },[]);
  useEffect(()=>{void load().catch(()=>setError('No se pudieron cargar los agentes.'));},[load]);
  async function save() {
    setBusy(true);setError('');
    try {
      setRegistry(await rpc<Registry>('ai_agent_profile_manage',{p_action:editing?'edit':'create',
        p_id:editing?.id??null,p_revision:editing?.revision??null,p_data:form}));
      setForm(blank);setEditing(null);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo guardar el agente.');}
    finally{setBusy(false);}
  }
  async function action(p:AgentProfile,action:string) {
    setBusy(true);setError('');
    try {setRegistry(await rpc<Registry>('ai_agent_profile_manage',{p_action:action,p_id:p.id,p_revision:p.revision}));}
    catch(e){setError(e instanceof Error?e.message:'No se pudo cambiar el agente.');await load().catch(()=>undefined);}
    finally{setBusy(false);}
  }
  async function saveDelegation(){
    if(!delegateScope)return;
    setBusy(true);setError('');
    try {setDelegations(await rpc<Delegation[]>('ai_agent_delegation_manage',{p_profile:delegateScope.id,p_revision:delegateScope.revision,p_targets:targets}));
      setDelegateScope(null);await load();
    } catch(e){setError(e instanceof Error?e.message:'No se pudieron guardar los destinos.');await load().catch(()=>undefined);}
    finally{setBusy(false);}
  }
  function edit(p:AgentProfile) {
    setEditing(p);setForm({name:p.name,goal:p.goal,destination:p.destination,tools:p.tools,model:p.model,effort:p.effort});
  }
  async function saveScope(){
    if(!scope)return;
    setBusy(true);setError('');
    try {
      setRegistry(await rpc<Registry>('ai_agent_action_scope_manage',{p_profile:scope.id,p_revision:scope.revision,p_actions:actions}));
      setScope(null);
    } catch(e){setError(e instanceof Error?e.message:'No se pudieron guardar los permisos.');await load().catch(()=>undefined);}
    finally{setBusy(false);}
  }
  return <section className="space-y-4">
    <h2 className="text-lg font-bold">Agentes internos</h2>
    <p className="text-sm text-[var(--ink-muted)]">Configurá agentes de lectura para chats internos. Cada perfil usa solo las herramientas que autorices.</p>
    {!editing && <AgentSetupChat onPrepare={data=>{
      if((form.name || form.goal || form.tools.length) && !window.confirm('¿Reemplazar el formulario actual con este borrador?'))return false;
      setForm({...blank,...data});return true;
    }}/>}
    <div className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">{editing?'Editar agente':'Crear agente en borrador'}</h3>
      <label className="text-sm">Nombre<input className={field} value={form.name} maxLength={80} onChange={e=>setForm({...form,name:e.target.value})}/></label>
      <label className="text-sm">Objetivo y estilo<textarea className={field} rows={3} maxLength={1200} value={form.goal} onChange={e=>setForm({...form,goal:e.target.value})}
        placeholder="Recomendá productos según el presupuesto y explicá las diferencias." /></label>
      <label className="text-sm">Área<select className={field} value={form.destination} onChange={e=>setForm({...form,destination:e.target.value})}>
        {destinations.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Modelo<select className={field} value={form.model} onChange={e=>setForm({...form,model:e.target.value})}>
          <option value="gpt-6-luna">Luna</option><option value="gpt-6.1-sol">Sol</option><option value="gpt-6-astra">Astra</option></select></label>
        <label className="text-sm">Razonamiento<select className={field} value={form.effort} onChange={e=>setForm({...form,effort:e.target.value})}>
          {['low','medium','high','xhigh'].map((v,i)=><option key={v} value={v}>{['Bajo','Medio','Alto','Muy alto'][i]}</option>)}</select></label>
      </div>
      <fieldset className="space-y-2"><legend className="text-sm font-semibold">Herramientas de lectura</legend>
        <div className="grid gap-2 sm:grid-cols-2">{registry.capabilities.filter(c=>!['previsualizar_cambio','proponer_desde_preview','agente_consultar'].includes(c.name)).map(c=><label key={c.name} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.tools.includes(c.name)} onChange={e=>setForm({...form,tools:e.target.checked?[...form.tools,c.name]:form.tools.filter(x=>x!==c.name)})}/>{c.description}
        </label>)}</div>
      </fieldset>
      <div className="flex gap-2"><button className={button} disabled={busy || form.name.trim().length<2 || form.goal.trim().length<2} onClick={()=>void save()}>Guardar</button>
        {editing && <button className={button} onClick={()=>{setEditing(null);setForm(blank);}}>Cancelar</button>}</div>
    </div>
    {error && <p role="alert">{error}</p>}
    {registry.profiles.map(p=><article key={p.id} className="space-y-2 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">{p.name} · {statuses[p.status]}</h3><p className="text-sm">{p.goal}</p>
      <p className="text-xs text-[var(--ink-muted)]">{destinations.find(([id])=>id===p.destination)?.[1]} · {p.model} · {p.tools.length} herramientas</p>
      {p.status!=='archived' && <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy} onClick={()=>edit(p)}>Editar</button>
        <button className={button} disabled={busy} onClick={()=>{setScope(p);setActions(p.action_keys??[]);}}>Permisos de propuestas</button>
        <button className={button} disabled={busy} onClick={()=>{setDelegateScope(p);setTargets(delegations.filter(d=>d.caller_id===p.id).map(d=>d.target_id));}}>Delegación</button>
        <button className={button} disabled={busy} onClick={()=>void action(p,p.status==='active'?'pause':'activate')}>{p.status==='active'?'Pausar':'Activar para chats internos'}</button>
        <button className={button} disabled={busy} onClick={()=>{if(window.confirm('¿Archivar este agente? Ya no podrá usarse.'))void action(p,'archive');}}>Archivar</button>
      </div>}
    </article>)}
    {delegateScope&&<section className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">Consultas de {delegateScope.name}</h3>
      <p className="text-sm">Elegí hasta cuatro agentes activos. Responden solo con texto y sin herramientas. Guardar pausa al agente que consulta.</p>
      {registry.profiles.filter(p=>p.id!==delegateScope.id && (p.status==='active'||targets.includes(p.id))).map(p=><label key={p.id} className="flex gap-2 text-sm"><input type="checkbox" checked={targets.includes(p.id)} disabled={p.status!=='active'&&!targets.includes(p.id)||targets.length>=4&&!targets.includes(p.id)}
        onChange={e=>setTargets(e.target.checked?[...targets,p.id]:targets.filter(id=>id!==p.id))}/>{p.name} {p.status!=='active'&&'(inactivo)'}</label>)}
      <div className="flex gap-2"><button className={button} disabled={busy} onClick={()=>void saveDelegation()}>Guardar destinos</button>
        <button className={button} disabled={busy} onClick={()=>setDelegateScope(null)}>Cancelar</button></div>
    </section>}
    {scope&&<section className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">Propuestas de {scope.name}</h3>
      <p className="text-sm">Cada presupuesto o pedido requiere confirmación del propietario. Guardar estos permisos pausa el agente.</p>
      {([['quote.create','Preparar presupuestos'],['order.create','Preparar pedidos']] as const).map(([key,label])=>
        <label key={key} className="flex gap-2 text-sm"><input type="checkbox" checked={actions.includes(key)}
          onChange={e=>setActions(e.target.checked?[...actions,key]:actions.filter(x=>x!==key))}/>{label}</label>)}
      <div className="flex gap-2"><button className={button} disabled={busy} onClick={()=>void saveScope()}>Guardar permisos</button>
        <button className={button} disabled={busy} onClick={()=>setScope(null)}>Cancelar</button></div>
    </section>}
  </section>;
}
