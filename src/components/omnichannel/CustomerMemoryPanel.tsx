import {useEffect,useState} from 'react';
import {rpc} from '../../lib/omnichannel/api';

type Preference={key:'color'|'entrega';value:string|null;blocked:boolean;expires_at:string|null};
type Memory={enabled:boolean;preferences:Preference[]};
type Customer={id:string;name:string};
const options={color:['azul','rojo','verde','negro','blanco','rosa','violeta','gris','amarillo','naranja'],
  entrega:['retiro','envio']};
const btn='rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const field='rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm';

export default function CustomerMemoryPanel(){
  const [enabled,setEnabled]=useState(false),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false);
  const [query,setQuery]=useState(''),[customers,setCustomers]=useState<Customer[]>([]);
  const [customer,setCustomer]=useState<Customer|null>(null),[preferences,setPreferences]=useState<Preference[]>([]);
  const [values,setValues]=useState({color:'azul',entrega:'retiro'}),[notice,setNotice]=useState('');
  useEffect(()=>{void rpc<Memory>('ai_customer_preferences_manage',{p_action:'list'}).then(m=>{
    setEnabled(m.enabled);setLoaded(true);
  }).catch(()=>setNotice('No se pudo cargar la memoria de clientes.'));},[]);
  async function manage(action:string,key?:'color'|'entrega',value?:string,selected=customer){
    setBusy(true);setNotice('');
    try{
      const result=await rpc<Memory>('ai_customer_preferences_manage',{p_action:action,p_customer:selected?.id??null,p_key:key??null,p_value:value??null});
      setEnabled(result.enabled);setPreferences(result.preferences);
      if(action==='disable'){setCustomer(null);setCustomers([]);setPreferences([]);}
      if(action!=='list')setNotice('Cambios guardados.');
    }catch(e){setNotice(e instanceof Error?e.message:'No se pudo guardar la memoria.');}
    finally{setBusy(false);}
  }
  async function search(){
    setBusy(true);setNotice('');setCustomer(null);setPreferences([]);
    try{const r=await rpc<{customers:Customer[]}>('omni_crm_options',{p_query:query});setCustomers(r.customers);}
    catch{setNotice('No se pudieron buscar clientes.');}finally{setBusy(false);}
  }
  async function select(c:Customer){setCustomer(c);await manage('list',undefined,undefined,c);}
  return <section className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-5">
    <h3 className="font-semibold">Memoria de preferencias de clientes</h3>
    <p className="text-sm text-[var(--ink-muted)]">Aprende preferencias explícitas de color y entrega durante 90 días, solo para clientes vinculados y confirmados en el CRM. Podés corregirlas u olvidarlas.</p>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} disabled={!loaded||busy}
      onChange={e=>void manage(e.target.checked?'enable':'disable')}/>Activar memoria entre visitas</label>
    {enabled&&<div className="space-y-3">
      <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void search();}}>
        <input className={field} placeholder="Buscar cliente del CRM" value={query} maxLength={100} onChange={e=>setQuery(e.target.value)}/>
        <button className={btn} disabled={busy||query.trim().length<2}>Buscar</button>
      </form>
      {customers.map(c=><button key={c.id} className={btn+' mr-2'} disabled={busy} onClick={()=>void select(c)}>{c.name}</button>)}
      {customer&&<div className="space-y-3"><p className="font-semibold">{customer.name}</p>
        {(['color','entrega'] as const).map(key=>{
          const p=preferences.find(x=>x.key===key);
          return <div key={key} className="space-y-2 rounded-lg border border-[var(--line)] p-3">
            <p className="text-sm">{key==='color'?'Color':'Entrega'} · {p?.blocked?'Aprendizaje bloqueado':p?.value??'Sin preferencia'}
              {p?.expires_at&&' · vence '+new Date(p.expires_at).toLocaleDateString('es-AR')}</p>
            <div className="flex flex-wrap gap-2">
              <select className={field} value={values[key]} onChange={e=>setValues({...values,[key]:e.target.value})}>
                {options[key].map(v=><option key={v} value={v}>{v}</option>)}
              </select>
              <button className={btn} disabled={busy} onClick={()=>void manage('set',key,values[key])}>Guardar preferencia</button>
              <button className={btn} disabled={busy} onClick={()=>void manage(p?.blocked?'allow':'forget',key)}>{p?.blocked?'Permitir aprendizaje':'Olvidar y bloquear'}</button>
            </div>
          </div>;
        })}</div>}
    </div>}
    {notice&&<p role="status" className="text-sm">{notice}</p>}
  </section>;
}
