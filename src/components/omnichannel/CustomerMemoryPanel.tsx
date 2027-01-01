import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {rpc} from '../../lib/omnichannel/api';

export default function CustomerMemoryPanel(){
  const [enabled,setEnabled]=useState(false),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  useEffect(()=>{void rpc<{enabled:boolean}>('ai_customer_preferences_manage',{p_action:'list'})
    .then(r=>{setEnabled(r.enabled);setLoaded(true);}).catch(()=>setNotice('No se pudo cargar la memoria.'));},[]);
  async function toggle(next:boolean){
    if(!next&&!window.confirm('Se eliminarán los datos permanentes y resúmenes automáticos de esta memoria. Las notas internas se conservarán. ¿Continuar?'))return;
    setBusy(true);setNotice('');
    try{const r=await rpc<{enabled:boolean}>('ai_customer_preferences_manage',{p_action:next?'enable':'disable'});
      setEnabled(r.enabled);setNotice('Configuración guardada.');}
    catch{setNotice('Solo la administración puede cambiar esta configuración.');}finally{setBusy(false);}
  }
  return <section className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-5">
    <h3 className="font-semibold">Memoria inteligente de clientes</h3>
    <p className="text-sm text-[var(--ink-muted)]">Luna prepara resúmenes y notas privadas. Los datos permanentes se comparten entre visitas cuando el cliente está vinculado y confirmado en el CRM.</p>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} disabled={!loaded||busy}
      onChange={e=>void toggle(e.target.checked)}/>Activar memoria automática para el negocio</label>
    <Link className="text-sm underline" to="/omnichannel">Abrir bandeja omnicanal</Link>
    {notice&&<p role="status" className="text-sm">{notice}</p>}
  </section>;
}
