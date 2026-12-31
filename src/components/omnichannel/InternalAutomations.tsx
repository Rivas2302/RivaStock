import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Plus, Package, Activity } from 'lucide-react';
import { rpc } from '../../lib/omnichannel/api';

type Config={name:string;kind:'weekly_sales'|'low_stock';timezone:string;weekday:number;hour:number;threshold:number};
type Automation=Config & {id:string;active:boolean;revision:number;last_error:string|null;last_checked?:string|null};
type List={scheduler_available:boolean;items:Automation[]};
type Run={id:string;event_key:string;result:unknown;created_at:string};
const blank:Config={name:'',kind:'weekly_sales',timezone:'America/Argentina/Buenos_Aires',weekday:1,hour:9,threshold:3};
const days=['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
const field='block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm';
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';

export default function InternalAutomations() {
  const [formOpen,setFormOpen]=useState(false);
  const [list,setList]=useState<List|null>(null);
  const [form,setForm]=useState<Config>(blank);
  const [editing,setEditing]=useState<Automation|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [details,setDetails]=useState<{id:string;value:unknown}|null>(null);
  const load=useCallback(async()=>setList(await rpc<List>('ai_internal_automation_manage',{p_action:'list'})),[]);
  useEffect(()=>{void load().catch(()=>setError('No se pudieron cargar las automatizaciones.'));},[load]);
  async function save() {
    setBusy(true);setError('');
    try {
      setList(await rpc<List>('ai_internal_automation_manage',{p_action:editing?'edit':'create',p_id:editing?.id??null,
        p_revision:editing?.revision??null,p_data:form}));
      setEditing(null);setForm(blank);setFormOpen(false);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.');}
    finally{setBusy(false);}
  }
  async function act(a:Automation,action:string) {
    setBusy(true);setError('');
    try {
      const result=await rpc<List|Run[]|Record<string,unknown>>('ai_internal_automation_manage',{
        p_action:action,p_id:a.id,p_revision:a.revision});
      if(action==='preview'||action==='history') setDetails({id:a.id,value:result});
      else setList(result as List);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo completar la operación.');}
    finally{setBusy(false);}
  }
  function edit(a:Automation) {
    setEditing(a);setFormOpen(true);setForm({name:a.name,kind:a.kind,timezone:a.timezone,weekday:a.weekday,hour:a.hour,threshold:a.threshold});
  }
  return <section className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-bold">Automatizaciones internas</h2>
      <p className="mt-1 text-sm text-[var(--ink-muted)]">Informes de ventas y avisos de stock. No envían mensajes ni modifican existencias.</p></div>
      <button disabled={!list||busy||formOpen} className={button+' inline-flex items-center gap-2 bg-[var(--action-bg)] text-[var(--action-ink)]'} onClick={()=>{setForm(blank);setEditing(null);setFormOpen(true);}}><Plus size={17}/> Nueva automatización</button>
    </div>
    {list&&<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{[['Activas',list.items.filter(a=>a.active).length],['En pausa',list.items.filter(a=>!a.active).length],['Programador',list.scheduler_available?'Disponible':'No disponible']].map(([label,value])=><div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4" key={label}><span className="text-xs text-[var(--ink-muted)]">{label}</span><p className="mt-1 text-lg font-bold">{value}</p></div>)}</div>}
    {!list&&!error&&<p role="status">Cargando automatizaciones…</p>}
    {list&&!list.items.length&&!formOpen&&<div className="rounded-xl border border-dashed border-[var(--line)] p-6"><CalendarClock size={25} className="mb-2 text-[var(--brand)]"/><h3 className="font-semibold">No hay automatizaciones configuradas</h3><p className="mt-1 text-sm text-[var(--ink-muted)]">Creá un informe semanal o una alerta por stock bajo y revisá el resultado antes de activarla.</p></div>}
    {list && !list.scheduler_available && <p role="status">El programador no está disponible. Podés guardar borradores y probarlos manualmente.</p>}
    {formOpen&&<div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <h3 className="font-semibold">{editing?'Editar automatización':'Nueva automatización'}</h3>
      <label className="text-sm">Nombre<input className={field} value={form.name} maxLength={80} onChange={e=>setForm({...form,name:e.target.value})}/></label>
      <label className="text-sm">Tipo<select className={field} value={form.kind} onChange={e=>setForm({...form,kind:e.target.value as Config['kind']})}>
        <option value="weekly_sales">Informe semanal de ventas</option><option value="low_stock">Alerta por stock bajo</option>
      </select></label>
      {form.kind==='weekly_sales' ? <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm">Día<select className={field} value={form.weekday} onChange={e=>setForm({...form,weekday:Number(e.target.value)})}>
          {days.map((d,i)=><option key={d} value={i}>{d}</option>)}</select></label>
        <label className="text-sm">Hora<input className={field} type="number" min={0} max={23} value={form.hour} onChange={e=>setForm({...form,hour:Number(e.target.value)})}/></label>
      </div> : <label className="text-sm">Avisar por debajo de<input className={field} type="number" min={1} max={1000000} value={form.threshold} onChange={e=>setForm({...form,threshold:Number(e.target.value)})}/></label>}
      <label className="text-sm">Zona horaria<input className={field} value={form.timezone} onChange={e=>setForm({...form,timezone:e.target.value})}/></label>
      <div className="flex gap-2"><button className={button} disabled={busy||form.name.trim().length<2} onClick={()=>void save()}>Guardar en pausa</button>
        {editing && <button className={button} onClick={()=>{setEditing(null);setForm(blank);}}>Cancelar</button>}</div>
    </div>}
    {error && <p role="alert">{error}</p>}
    {list?.items.map(a=><article key={a.id} className="space-y-2 rounded-xl border border-[var(--line)] p-4">
      <div className="flex items-center gap-3"><span className="grid size-10 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand)]">{a.kind==='weekly_sales'?<CalendarClock size={20}/>:<Package size={20}/>}</span><h3 className="flex-1 font-semibold">{a.name}</h3><span className="rounded-full bg-[var(--surface-muted)] px-2 py-1 text-xs font-semibold">{a.active?'Activa':'En pausa'}</span></div>
      <p className="text-sm">{a.kind==='weekly_sales'?`${days[a.weekday]} a las ${a.hour}:00`:`Stock menor que ${a.threshold}`} · {a.timezone}</p>
      {a.last_checked&&<p className="text-xs text-[var(--ink-muted)]">Última comprobación: {new Date(a.last_checked).toLocaleString('es-AR')}</p>}
      {a.last_error && <p role="alert">{a.last_error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy} onClick={()=>void act(a,'preview')}>Vista previa</button>
        <button className={button} disabled={busy} onClick={()=>void act(a,'history')}>Historial</button>
        <button className={button} disabled={busy} onClick={()=>edit(a)}>Editar</button>
        <button className={button} disabled={busy||(!a.active&&!list.scheduler_available)}
          onClick={()=>void act(a,a.active?'pause':'activate')}>{a.active?'Pausar':'Activar'}</button>
      </div>
      {details?.id===a.id && <div className="space-y-2 rounded-lg bg-[var(--surface-muted)] p-3"><div className="flex items-center justify-between gap-2"><h4 className="flex items-center gap-2 text-sm font-semibold"><Activity size={16}/> {Array.isArray(details.value)?'Historial':'Vista previa'}</h4><button className={button} onClick={()=>setDetails(null)}>Cerrar</button></div>
        {Array.isArray(details.value)?details.value.length?(details.value as Run[]).map(run=><div key={run.id} className="space-y-2 border-t border-[var(--line)] pt-2"><p className="text-xs text-[var(--ink-muted)]">{new Date(run.created_at).toLocaleString('es-AR')}</p><AutomationResult value={run.result}/></div>):<p className="text-sm">Todavía no hay ejecuciones.</p>:<AutomationResult value={details.value}/>}
      </div>}
    </article>)}
  </section>;
}

function AutomationResult({value}:{value:unknown}){
  if(!value||typeof value!=='object')return <p className="text-sm">No hay resultados disponibles.</p>;
  const v=value as Record<string,unknown>;
  const fmt=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('es-AR',{style:'currency',currency:'ARS'}):'—';
  if('total_vendido' in v)return <dl className="grid gap-2 sm:grid-cols-3">{[['Vendido',fmt(v.total_vendido)],['Ventas',String(v.cantidad_ventas??'—')],['Ticket promedio',fmt(v.ticket_promedio)]].map(([k,n])=><div key={k}><dt className="text-xs text-[var(--ink-muted)]">{k}</dt><dd className="font-semibold">{n}</dd></div>)}</dl>;
  if(Array.isArray(v.items))return <div className="max-h-72 overflow-auto text-sm"><p className="mb-2 font-semibold">{String(v.total??v.items.length)} productos por debajo del umbral</p>{v.items.map((item,i)=><p className="flex justify-between gap-2 border-t border-[var(--line)] py-2" key={i}><span>{String(item.nombre??'Producto')}</span><strong>{String(item.stock??'—')}</strong></p>)}</div>;
  if(typeof v.producto==='string')return <p className="text-sm">{v.producto} · Stock: {String(v.stock??'—')}</p>;
  return <p className="text-sm">Resultado registrado. No hay un resumen compatible para mostrar.</p>;
}
