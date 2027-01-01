import { useCallback, useEffect, useState } from 'react';
import { Bot, Plus, Settings2, Users, Wrench, ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../AuthContext';
import { rpc } from '../../lib/omnichannel/api';
import { agentAreas } from '../../lib/agentSetup';
import { workspaceAgentTemplates } from '../../lib/workspaceAgentTemplates';
import AgentSetupChat from './AgentSetupChat';

export type AgentProfile = { id:string; name:string; goal:string; destination:string; tools:string[];
  model:string; effort:string; status:'draft'|'active'|'paused'|'archived'; revision:number; action_keys?:string[] };
type Capability={name:string;description:string;module:string|null;risk:string};
type Registry={profiles:AgentProfile[];capabilities:Capability[]};
type Delegation={caller_id:string;target_id:string};
const blank={name:'',goal:'',destination:'ventas',tools:[] as string[],model:'gpt-6-luna',effort:'xhigh'};
const destinations=agentAreas;
const friendlyModels:Record<string,string>={'gpt-6-luna':'GPT-6 Luna','gpt-6.1-sol':'GPT-6.1 Sol','gpt-6-astra':'GPT-6 Astra','codex-luna':'GPT-6 Luna','codex-sol':'GPT-6.1 Sol','codex-astra':'GPT-6 Astra','qwen-0.6b':'Qwen 0.6B','qwen-1.7b':'Qwen 1.7B'};
const statuses={draft:'Borrador',active:'Activo',paused:'Pausado',archived:'Archivado'};
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const field='block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm';

export default function InternalAgents() {
  const { ownerUid } = useAuth();
  const [attention,setAttention]=useState<{model:string;mode:string;delivery:string}|null>(null);
  const [attentionError,setAttentionError]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [formMode,setFormMode]=useState<'guided'|'manual'|null>(null);
  const [showArchived,setShowArchived]=useState(false);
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
    setRegistry(profiles);setDelegations(scopes);setLoaded(true);
  },[]);
  useEffect(()=>{void load().catch(()=>setError('No se pudieron cargar los agentes.'));},[load]);
  useEffect(()=>{
    if(!ownerUid)return;
    let live=true;
    setAttention(null);setAttentionError(false);
    void Promise.all([
      supabase.from('omni_settings').select('agent_text_model,suggestions_enabled,auto_reply_enabled,auto_scope_all').eq('owner_uid',ownerUid).maybeSingle(),
      rpc<string>('ai_unified_attention_manage'),
    ]).then(([settings,mode])=>{
      if(!live)return;
      if(settings.error){setAttentionError(true);return;}
      const row=settings.data;
      setAttention({mode,model:row?.agent_text_model??'Sin configurar',
        delivery:row?.suggestions_enabled ? row.auto_reply_enabled ? row.auto_scope_all ? 'Envío automático · todos los contactos' : 'Envío automático · contactos seleccionados' : 'Solo sugerencias' : 'Respuestas desactivadas'});
    }).catch(()=>{if(live)setAttentionError(true);});
    return()=>{live=false;};
  },[ownerUid]);
  async function save() {
    setBusy(true);setError('');
    try {
      setRegistry(await rpc<Registry>('ai_agent_profile_manage',{p_action:editing?'edit':'create',
        p_id:editing?.id??null,p_revision:editing?.revision??null,p_data:form}));
      setForm(blank);setEditing(null);setFormMode(null);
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
    setEditing(p);setFormMode('manual');setForm({name:p.name,goal:p.goal,destination:p.destination,tools:p.tools,model:p.model,effort:p.effort});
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
  const readCapabilities=registry.capabilities.filter(c=>!['previsualizar_cambio','proponer_desde_preview','agente_consultar'].includes(c.name));
  const visibleProfiles=registry.profiles.filter(p=>showArchived||p.status!=='archived');
  return <section className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div>
      <h2 className="text-xl font-bold">Tus agentes</h2>
      <p className="mt-1 text-sm text-[var(--ink-muted)]">Administrá quién atiende a clientes y qué asistentes están disponibles para tu equipo.</p>
    </div><button type="button" disabled={!loaded||busy||formMode!==null} onClick={()=>{setEditing(null);setForm(blank);setFormMode('guided');}} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--action-bg)] px-4 font-semibold text-[var(--action-ink)] disabled:opacity-50"><Plus size={17}/> Crear agente</button></div>
    <article className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3"><span className="grid size-12 shrink-0 place-items-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><Bot size={25}/></span><div>
          <h3 className="font-bold">Atención al cliente</h3>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">WhatsApp, Instagram y Messenger · agente de la bandeja omnicanal</p>
          {attention ? <p className="mt-2 text-sm">{friendlyModels[attention.model]??attention.model} · {attention.mode==='enabled'?'Atención unificada':attention.mode==='paused'?'Pausado':'Flujo anterior'}<br/>{attention.delivery}</p> : <p role="status" className="mt-2 text-sm">{attentionError?'No se pudo consultar la configuración.':'Consultando configuración…'}</p>}
        </div></div>
        <Link to="/ia/conocimientos/atencion" className={button}><Settings2 size={15} className="mr-1 inline"/> Configurar atención</Link>
      </div><div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--line)] pt-3"><Link className={button} to="/ia/conocimientos/ensenar">Entrenar</Link><Link className={button} to="/ia/conocimientos/probar">Probar conversación</Link><Link className={button} to="/omnichannel">Abrir bandeja <ArrowRight size={14} className="inline"/></Link></div>
    </article>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-lg font-semibold"><Users size={19}/> Agentes internos {loaded&&<span className="text-sm font-normal text-[var(--ink-muted)]">· {registry.profiles.filter(p=>p.status==='active').length} activos</span>}</h3>
      {registry.profiles.some(p=>p.status==='archived')&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={showArchived} onChange={e=>setShowArchived(e.target.checked)}/>Ver archivados</label>}
    </div>
    {error && <p role="alert" className="rounded-lg border border-[var(--line)] p-3 text-sm">{error}</p>}
    {!loaded&&!error&&<p role="status" className="text-sm text-[var(--ink-muted)]">Cargando agentes…</p>}
    {loaded&&!visibleProfiles.length&&<div className="rounded-xl border border-dashed border-[var(--line)] p-6"><p className="font-semibold">Todavía no tenés agentes internos</p><p className="mt-1 text-sm text-[var(--ink-muted)]">Podés crear un asistente de ventas, stock u otra área. No es necesario para que funcione la atención al cliente.</p></div>}
    {visibleProfiles.map(p=><article key={p.id} className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <div className="flex items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><Bot size={20}/></span><div className="min-w-0 flex-1"><h3 className="font-bold">{p.name}</h3><p className="text-sm text-[var(--ink-muted)]">{destinations.find(([id])=>id===p.destination)?.[1]} · {friendlyModels[p.model]??p.model}</p></div><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${p.status==='active'?'bg-[var(--brand-soft)] text-[var(--brand)]':'bg-[var(--surface-muted)] text-[var(--ink-muted)]'}`}>{statuses[p.status]}</span></div>
      <p className="whitespace-pre-wrap text-sm">{p.goal}</p>
      <p className="flex items-center gap-1 text-xs text-[var(--ink-muted)]"><Wrench size={14}/> {p.tools.length} herramientas autorizadas · {p.status==='active'?'Disponible en chats internos':'No disponible en chats internos'}</p>
      {p.status!=='archived' && <div className="flex flex-wrap gap-2 border-t border-[var(--line)] pt-3">
        <button className={button} disabled={busy} onClick={()=>edit(p)}>Editar</button>
        <button className={button} disabled={busy} onClick={()=>{setScope(p);setActions(p.action_keys??[]);}}>Permisos de propuestas</button>
        <button className={button} disabled={busy} onClick={()=>{setDelegateScope(p);setTargets(delegations.filter(d=>d.caller_id===p.id).map(d=>d.target_id));}}>Delegación</button>
        <button className={button} disabled={busy} onClick={()=>void action(p,p.status==='active'?'pause':'activate')}>{p.status==='active'?'Pausar':'Activar para chats internos'}</button>
        <button className={button} disabled={busy} onClick={()=>{if(window.confirm('¿Archivar este agente? Ya no podrá usarse.'))void action(p,'archive');}}>Archivar</button>
      </div>}
    </article>)}
    {formMode&&<section className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">{editing?'Editar '+editing.name:'Nuevo agente interno'}</h3><button className={button} onClick={()=>{setEditing(null);setForm(blank);setFormMode(null);}}>Cancelar</button></div>
      {!editing&&<div className="flex gap-2"><button className={button} aria-pressed={formMode==='guided'} onClick={()=>setFormMode('guided')}>Configuración guiada</button><button className={button} aria-pressed={formMode==='manual'} onClick={()=>setFormMode('manual')}>Configuración manual</button></div>}
      {!editing&&formMode==='guided'&&<section className="space-y-2 rounded-xl border border-[var(--line)] p-4">
        <h4 className="text-sm font-semibold">Empezar con una plantilla</h4>
        <p className="text-xs text-[var(--ink-muted)]">Revisá las herramientas y el objetivo antes de crear el borrador.</p>
        <div className="flex flex-wrap gap-2">{workspaceAgentTemplates.map(template=><button key={template.name} className={button}
          onClick={()=>{if((form.name||form.goal||form.tools.length)&&!window.confirm('¿Reemplazar el borrador actual?'))return;
            const available=new Set(registry.capabilities.map(c=>c.name));
            setForm({...blank,...template,tools:template.tools.filter(t=>available.has(t))});setFormMode('manual');}}>{template.name}</button>)}</div>
      </section>}
      {formMode==='guided'&&<AgentSetupChat onPrepare={data=>{
        if((form.name || form.goal || form.tools.length) && !window.confirm('¿Reemplazar el formulario actual con este borrador?'))return false;
        setForm({...blank,...data});setFormMode('manual');return true;
      }}/>}
      {formMode==='manual'&&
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
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={!readCapabilities.length || readCapabilities.every(c=>form.tools.includes(c.name))}
            onClick={()=>setForm({...form,tools:[...new Set([...form.tools,...readCapabilities.map(c=>c.name)])]})}>Seleccionar todas las lecturas</button>
          <span className="text-xs text-[var(--ink-muted)]">Se guardan al confirmar el agente.</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">{readCapabilities.map(c=><label key={c.name} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.tools.includes(c.name)} onChange={e=>setForm({...form,tools:e.target.checked?[...form.tools,c.name]:form.tools.filter(x=>x!==c.name)})}/>{c.description}
        </label>)}</div>
      </fieldset>
      <div className="flex gap-2"><button className={button} disabled={busy || form.name.trim().length<2 || form.goal.trim().length<2} onClick={()=>void save()}>Guardar</button>
        {editing && <button className={button} onClick={()=>{setEditing(null);setForm(blank);}}>Cancelar</button>}</div>
    </div>
    }</section>}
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
