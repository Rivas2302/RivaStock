import { useState } from 'react';
import { Link } from 'react-router-dom';
import { rpc } from '../../lib/omnichannel/api';
import type { AgentProfile } from '../omnichannel/InternalAgents';

export default function ChatAgentBinding({chatId,disabled}:{chatId:string;disabled:boolean}) {
  const [open,setOpen]=useState(false);
  const [profiles,setProfiles]=useState<AgentProfile[]>([]);
  const [current,setCurrent]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function load() {
    setBusy(true);setError('');
    try {
      const [registry,binding]=await Promise.all([
        rpc<{profiles:AgentProfile[]}>('ai_agent_profile_manage',{p_action:'list'}),
        rpc<string|null>('ai_chat_agent_manage',{p_chat:chatId}),
      ]);
      setProfiles(registry.profiles.filter(p=>p.status==='active'));setCurrent(binding);
    } catch(e){setError(e instanceof Error?e.message:'No se pudo cargar el agente.');}
    finally{setBusy(false);}
  }
  async function change(value:string) {
    setBusy(true);setError('');
    try {await rpc('ai_chat_agent_manage',{p_chat:chatId,p_profile:value||null,p_change:true});setCurrent(value||null);}
    catch(e){setError(e instanceof Error?e.message:'No se pudo asignar el agente.');}
    finally{setBusy(false);}
  }
  return <div className="border-b border-[var(--line)] px-4 py-2 text-sm">
    <button type="button" className="font-semibold text-[var(--brand)]" aria-expanded={open}
      onClick={()=>{setOpen(!open);if(!open)void load();}}>Agente del chat</button>
    {open && <div className="mt-2 space-y-2">
      <select aria-label="Agente del chat" className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2"
        value={current??''} disabled={disabled||busy} onChange={e=>void change(e.target.value)}>
        <option value="">Chat general</option>
        {profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <Link className="text-[var(--brand)]" to="/ia/conocimientos/agentes">Administrar agentes</Link>
      {error && <p role="alert">{error}</p>}
    </div>}
  </div>;
}
