import { useCallback, useEffect, useState } from 'react';
import { rpc } from '../../lib/omnichannel/api';

type Config={name:string;kind:'weekly_sales'|'low_stock';timezone:string;weekday:number;hour:number;threshold:number};
type Automation=Config & {id:string;active:boolean;revision:number;last_error:string|null};
type List={scheduler_available:boolean;items:Automation[]};
type Run={id:string;event_key:string;result:unknown;created_at:string};
const blank:Config={name:'',kind:'weekly_sales',timezone:'America/Argentina/Buenos_Aires',weekday:1,hour:9,threshold:3};
const days=['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
const field='block w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm';
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';

export default function InternalAutomations() {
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
      setEditing(null);setForm(blank);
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
    setEditing(a);setForm({name:a.name,kind:a.kind,timezone:a.timezone,weekday:a.weekday,hour:a.hour,threshold:a.threshold});
  }
  return <section className="space-y-4">
    <h2 className="text-lg font-bold">Automatizaciones internas</h2>
    <p className="text-sm text-[var(--ink-muted)]">Prepará informes semanales y alertas de stock para revisar dentro de RivaStock. No envían mensajes ni modifican existencias.</p>
    {list && !list.scheduler_available && <p role="status">El programador no está disponible. Podés guardar borradores y probarlos manualmente.</p>}
    <div className="space-y-3 rounded-xl border border-[var(--line)] p-4">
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
    </div>
    {error && <p role="alert">{error}</p>}
    {list?.items.map(a=><article key={a.id} className="space-y-2 rounded-xl border border-[var(--line)] p-4">
      <h3 className="font-semibold">{a.name} · {a.active?'Activa':'En pausa'}</h3>
      <p className="text-sm">{a.kind==='weekly_sales'?`${days[a.weekday]} a las ${a.hour}:00`:`Stock menor que ${a.threshold}`} · {a.timezone}</p>
      {a.last_error && <p role="alert">{a.last_error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy} onClick={()=>void act(a,'preview')}>Vista previa</button>
        <button className={button} disabled={busy} onClick={()=>void act(a,'history')}>Historial</button>
        <button className={button} disabled={busy} onClick={()=>edit(a)}>Editar</button>
        <button className={button} disabled={busy||(!a.active&&!list.scheduler_available)}
          onClick={()=>void act(a,a.active?'pause':'activate')}>{a.active?'Pausar':'Activar'}</button>
      </div>
      {details?.id===a.id && <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--surface-muted)] p-3 text-xs">{JSON.stringify(details.value,null,2)}</pre>}
    </article>)}
  </section>;
}
