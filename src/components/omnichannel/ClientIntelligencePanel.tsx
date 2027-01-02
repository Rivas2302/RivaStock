import {useCallback,useEffect,useRef,useState} from 'react';
import {rpc} from '../../lib/omnichannel/api';

type Brief={need:string;discussed:string;agreed:string;pending:string};
type Fact={key:string;value:string;verification:'confirmed'|'unverified';origin:string;protected:boolean;blocked:boolean;observed_at:string;source_message_id:string|null};
type Note={id:string;body:string;category:string;verification:'confirmed'|'unverified';origin:string;model_id:string|null;actor_uid:string|null;
  edited_by:string|null;pinned:boolean;resolved:boolean;created_at:string;source_message_id:string|null};
type History={entity:string;entity_key:string;action:string;origin:string;actor_uid:string|null;created_at:string};
type Panel={enabled:boolean;linked:boolean;can_read_customer:boolean;customer_name:string|null;brief:Partial<Brief>;brief_protected:boolean;facts:Fact[];notes:Note[];history:History[];job_state:string|null};
type Customer={id:string;name:string};
const keys:Record<string,string>={name:'Nombre',address:'Dirección',locality:'Localidad',province:'Provincia',delivery:'Modalidad de entrega',
  delivery_hours:'Horarios de entrega',product_preference:'Preferencias de productos',customer_type:'Tipo de cliente',interest:'Intereses'};
const categories:Record<string,string>={general:'General',preferencia:'Preferencia',consulta:'Consulta',reclamo:'Reclamo',
  compromiso:'Compromiso',seguimiento:'Seguimiento',entrega:'Entrega'};
const briefKeys:Record<keyof Brief,string>={need:'Necesidad',discussed:'Conversado',agreed:'Acordado',pending:'Pendiente'};
const emptyBrief:Brief={need:'',discussed:'',agreed:'',pending:''};
const date=(s:string)=>new Date(s).toLocaleString('es-AR',{dateStyle:'short',timeStyle:'short'});
const labels:Record<string,string>={create:'Creado',edit:'Editado',delete:'Eliminado',update:'Actualizado',fact_set:'Corregido',
  fact_block:'Bloqueado',fact_allow:'Habilitado'};

export default function ClientIntelligencePanel({conversation,canWrite,operators=[]}:{conversation:string;canWrite:boolean;
  operators?:Array<{uid:string;label:string}>}){
  const [data,setData]=useState<Panel|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [tab,setTab]=useState<'memory'|'notes'|'history'>('memory');
  const [editing,setEditing]=useState<{kind:'note'|'fact'|'brief';id?:string}|null>(null);
  const [body,setBody]=useState(''),[category,setCategory]=useState('general'),[verification,setVerification]=useState<'confirmed'|'unverified'>('confirmed');
  const [pinned,setPinned]=useState(false),[resolved,setResolved]=useState(false),[brief,setBrief]=useState<Brief>(emptyBrief);
  const [source,setSource]=useState<string|null>(null);
  const [query,setQuery]=useState(''),[customers,setCustomers]=useState<Customer[]>([]);
  const current=useRef(conversation); current.current=conversation;
  const load=useCallback(async()=>{
    const result=await rpc<Panel>('omni_memory_panel',{p_action:'read',p_conversation:conversation});
    if(current.current===conversation)setData(result);
  },[conversation]);
  useEffect(()=>{
    setData(null);setEditing(null);setSource(null);setError('');setTab('memory');
    void load().catch(()=>setError('No se pudo cargar la memoria.'));
    const timer=window.setInterval(()=>{if(!document.hidden)void load().catch(()=>undefined);},15000);
    return ()=>window.clearInterval(timer);
  },[load]);
  async function action(name:string,payload:Record<string,unknown>={}){
    setBusy(true);setError('');
    try{
      await rpc('omni_memory_panel',{p_action:name,p_conversation:conversation,p_payload:payload});
      setEditing(null);setSource(null);await load();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.');}
    finally{setBusy(false);}
  }
  async function showSource(id:string){
    try{
      const m=await rpc<{body:string;occurred_at:string;direction:string}|null>('omni_memory_panel',
        {p_action:'source',p_conversation:conversation,p_payload:{id}});
      setSource(m ? date(m.occurred_at)+' · '+(m.direction==='incoming'?'Cliente':'Comercio')+'\n'+m.body : 'Mensaje no disponible.');
    }catch{setSource('No se pudo consultar el mensaje.');}
  }
  async function searchCustomers(){
    setBusy(true);setError('');
    try{setCustomers(await rpc<Customer[]>('omni_memory_panel',{p_action:'customer_search',p_conversation:conversation,p_payload:{query}}));}
    catch{setError('No se pudieron buscar clientes.');}finally{setBusy(false);}
  }
  async function linkCustomer(c:Customer){
    setBusy(true);setError('');
    try{
      const proposal=await rpc<{id:string}>('omni_crm_propose',{p_conversation:conversation,p_kind:'link',p_customer:c.id});
      await rpc('omni_crm_confirm',{p_id:proposal.id});
      setCustomers([]);setQuery('');await load();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo vincular el cliente.');}
    finally{setBusy(false);}
  }
  function editNote(n?:Note){
    setBody(n?.body??'');setCategory(n?.category??'general');setVerification(n?.verification??'confirmed');
    setPinned(n?.pinned??false);setResolved(n?.resolved??false);setEditing({kind:'note',id:n?.id});setSource(null);
  }
  function editFact(key:string,value=''){
    setBody(value);setEditing({kind:'fact',id:key});setSource(null);
  }
  function editBrief(){
    setBrief({...emptyBrief,...data?.brief});setEditing({kind:'brief'});setSource(null);
  }
  const btn='ci-button';
  const author=(uid:string|null)=>operators.find(o=>o.uid===uid)?.label??'Operador';
  return <section className="omni-detail-section ci-panel" aria-label="Memoria privada del cliente">
    <h3>Memoria del cliente</h3>
    <p className="omni-muted">Solo visible para el equipo del negocio.</p>
    <div className="ci-tabs" role="tablist" aria-label="Información privada">
      {([['memory','Memoria'],['notes','Notas'],['history','Historial']] as const).map(([id,label])=>
        <button key={id} type="button" role="tab" aria-selected={tab===id} onClick={()=>{setTab(id);setEditing(null);setSource(null);}}>{label}</button>)}
    </div>
    {error&&<p role="alert" className="ci-error">{error}</p>}
    {!data&&!error&&<p className="omni-muted">Cargando memoria…</p>}
    {data&&<>
      {!data.enabled&&<div className="ci-card"><p>La memoria automática está desactivada para este negocio.</p>
        {canWrite&&<button type="button" className={btn} disabled={busy} onClick={async()=>{
          setBusy(true);setError('');
          try{await rpc('ai_customer_preferences_manage',{p_action:'enable'});await load();}
          catch{setError('Solo la administración puede activar la memoria.');}finally{setBusy(false);}
        }}>Activar para el negocio</button>}</div>}
      {tab==='memory'&&<>
        <div className="ci-card"><div className="ci-heading"><strong>Resumen de conversación</strong>
          {canWrite&&data.enabled&&<button type="button" className={btn} onClick={editBrief}>Editar</button>}</div>
          {Object.entries(briefKeys).map(([key,label])=><p key={key}><b>{label}</b> · {data.brief[key as keyof Brief]||'Sin registrar'}</p>)}
          {data.brief_protected&&<small>Corregido por el equipo</small>}
          {canWrite&&data.brief_protected&&<button className={btn} disabled={busy}
            onClick={()=>void action('brief_allow')}>Permitir actualización automática</button>}
        </div>
        <div className="ci-card"><strong>Datos permanentes</strong>
          {data.linked&&data.can_read_customer&&<small>Cliente CRM · {data.customer_name}</small>}
          {canWrite&&data.can_read_customer&&<>
            {data.linked&&<button className={btn} disabled={busy} onClick={()=>{if(window.confirm('¿Desvincular este cliente del CRM?'))void action('unlink');}}>Desvincular</button>}
            <form className="ci-actions" onSubmit={e=>{e.preventDefault();void searchCustomers();}}>
              <input className="omni-field" placeholder="Buscar cliente en CRM" value={query} maxLength={100} onChange={e=>setQuery(e.target.value)}/>
              <button className={btn} disabled={busy||query.trim().length<2}>Buscar</button>
            </form>
            {customers.map(c=><button key={c.id} className={btn} disabled={busy} onClick={()=>void linkCustomer(c)}>Vincular a {c.name}</button>)}
          </>}
          {!data.linked?<p>Vinculá y confirmá el cliente del CRM para recordar datos entre visitas.</p>:
            !data.enabled?<p>Activá la memoria para usar datos entre visitas.</p>:<>
              {data.facts.map(f=><div key={f.key} className="ci-item"><p><b>{keys[f.key]??f.key}</b> · {f.blocked?'Bloqueado':f.value}</p>
                <small>{f.blocked?'Bloqueado':f.verification==='confirmed'?'Confirmado':'Por verificar'} · {f.origin==='ai'?'IA':'Operador'} · {date(f.observed_at)}</small>
                {canWrite&&<div className="ci-actions">
                  {!f.blocked&&<button className={btn} onClick={()=>editFact(f.key,f.value)}>Corregir</button>}
                  {!f.blocked&&f.protected&&<button className={btn} disabled={busy}
                    onClick={()=>void action('fact_allow',{key:f.key})}>Permitir actualización IA</button>}
                  <button className={btn} disabled={busy} onClick={()=>void action(f.blocked?'fact_allow':'fact_block',{key:f.key})}>
                    {f.blocked?'Permitir aprendizaje':'Olvidar y bloquear'}</button>
                </div>}
                {f.source_message_id&&<button className={btn} onClick={()=>void showSource(f.source_message_id!)}>Ver origen</button>}
              </div>)}
              {canWrite&&<label className="ci-label">Agregar dato
                <select className="omni-field" value="" onChange={e=>editFact(e.target.value)}>
                  <option value="">Elegir dato</option>{Object.entries(keys).filter(([k])=>!data.facts.some(f=>f.key===k)).map(([k,v])=><option key={k} value={k}>{v}</option>)}
                </select></label>}
            </>}
        </div>
        <div className="ci-card"><strong>Seguimientos pendientes</strong>
          {data.notes.filter(n=>!n.resolved&&['seguimiento','reclamo','compromiso','entrega'].includes(n.category)).map(n=>
            <div className="ci-item" key={n.id}><p>{n.body}</p>{canWrite&&<button className={btn} disabled={busy}
              onClick={()=>void action('note_edit',{...n,resolved:true})}>Marcar resuelto</button>}</div>)}
          {!data.notes.some(n=>!n.resolved&&['seguimiento','reclamo','compromiso','entrega'].includes(n.category))&&<p>Sin seguimientos abiertos.</p>}
        </div>
      </>}
      {tab==='notes'&&<>
        <div className="ci-heading"><strong>Notas internas</strong>{canWrite&&<button className={btn} onClick={()=>editNote()}>Agregar</button>}</div>
        {data.notes.length===0&&<p className="omni-muted">Sin notas internas.</p>}
        {data.notes.map(n=><div className="ci-card" key={n.id}><div className="ci-heading"><strong>{categories[n.category]??n.category}</strong>
          {n.pinned&&<small>Fijada</small>}</div><p>{n.body}</p>
          <small>{n.origin==='ai'?'Luna (IA)':author(n.actor_uid)}{n.edited_by&&n.origin==='ai'?' · Editada por '+author(n.edited_by):''} · {n.verification==='confirmed'?'Confirmado':'Por verificar'} · {date(n.created_at)}{n.resolved?' · Resuelto':''}</small>
          <div className="ci-actions">
            {n.source_message_id&&<button className={btn} onClick={()=>void showSource(n.source_message_id!)}>Ver mensaje</button>}
            {canWrite&&<>
              <button className={btn} onClick={()=>editNote(n)}>Editar</button>
              <button className={btn} disabled={busy} onClick={()=>void action('note_edit',{...n,pinned:!n.pinned})}>{n.pinned?'Desfijar':'Fijar'}</button>
              <button className={btn} disabled={busy} onClick={()=>{if(window.confirm('¿Eliminar esta nota interna?'))void action('note_delete',{id:n.id});}}>Eliminar</button>
            </>}
          </div></div>)}
      </>}
      {tab==='history'&&<div className="ci-card"><strong>Historial de cambios</strong>
        {data.history.length===0?<p>Sin cambios registrados.</p>:data.history.map((h,i)=><div key={i} className="ci-item">
          <p>{labels[h.action]??h.action} · {h.entity==='fact'?'Dato':h.entity==='note'?'Nota':'Resumen'}</p>
          <small>{h.origin==='ai'?'Luna':h.origin==='operator'?author(h.actor_uid):'Sistema'} · {date(h.created_at)}</small>
        </div>)}</div>}
      {editing&&<form className="ci-card ci-editor" onSubmit={e=>{
        e.preventDefault();
        if(editing.kind==='note')void action(editing.id?'note_edit':'note_add',{id:editing.id,body,category,verification,pinned,resolved});
        if(editing.kind==='fact')void action('fact_set',{key:editing.id,value:body});
        if(editing.kind==='brief')void action('brief_set',{brief});
      }}>
        {editing.kind==='note'&&<>
          <label className="ci-label">Nota<textarea className="omni-field" required maxLength={1200} value={body} onChange={e=>setBody(e.target.value)}/></label>
          <label className="ci-label">Categoría<select className="omni-field" value={category} onChange={e=>setCategory(e.target.value)}>
            {Object.entries(categories).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
          <label className="ci-label">Verificación<select className="omni-field" value={verification} onChange={e=>setVerification(e.target.value as typeof verification)}>
            <option value="confirmed">Confirmado</option><option value="unverified">Por verificar</option></select></label>
          <label><input type="checkbox" checked={pinned} onChange={e=>setPinned(e.target.checked)}/> Fijada</label>
          <label><input type="checkbox" checked={resolved} onChange={e=>setResolved(e.target.checked)}/> Resuelta</label>
        </>}
        {editing.kind==='fact'&&<label className="ci-label">{keys[editing.id??'']}
          {editing.id==='customer_type'?<select className="omni-field" required value={body} onChange={e=>setBody(e.target.value)}>
            <option value="">Elegir</option><option value="minorista">Minorista</option><option value="revendedor">Revendedor</option></select>:
            <input className="omni-field" required maxLength={240} value={body} onChange={e=>setBody(e.target.value)}/>}</label>}
        {editing.kind==='brief'&&(Object.keys(briefKeys) as Array<keyof Brief>).map(k=><label className="ci-label" key={k}>{briefKeys[k]}
          <textarea className="omni-field" required={k==='need'} maxLength={400} value={brief[k]} onChange={e=>setBrief({...brief,[k]:e.target.value})}/></label>)}
        <div className="ci-actions"><button className={btn} disabled={busy}>Guardar</button>
          <button type="button" className={btn} onClick={()=>setEditing(null)}>Cancelar</button></div>
      </form>}
      {data.enabled&&(data.job_state==='failed'||data.job_state===null)&&canWrite&&
        <button className={btn} disabled={busy} onClick={()=>void action('retry')}>Actualizar memoria</button>}
      {source&&<div className="ci-card"><strong>Mensaje original</strong><p style={{whiteSpace:'pre-wrap'}}>{source}</p>
        <button className={btn} onClick={()=>setSource(null)}>Cerrar</button></div>}
    </>}
  </section>;
}
