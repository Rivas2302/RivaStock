import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { rpc } from '../../lib/omnichannel/api';
import type { AgentProfile } from '../omnichannel/InternalAgents';

export default function ChatAgentBinding({chatId,disabled}:{chatId:string;disabled:boolean}) {
  const [profile,setProfile]=useState<AgentProfile|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    void Promise.all([
      rpc<{profiles:AgentProfile[]}>('ai_agent_profile_manage',{p_action:'list'}),
      rpc<string|null>('ai_chat_agent_manage',{p_chat:chatId}),
    ]).then(([registry,id])=>{if(live){setProfile(registry.profiles.find(p=>p.id===id)??null);setError('');}})
      .catch(()=>{if(live)setError('No se pudo verificar el agente asignado.');});
    return ()=>{live=false;};
  },[chatId]);
  return <div className="border-b border-[var(--line)] px-4 py-2 text-xs text-[var(--ink-muted)]">
    {error?<p role="alert">{error}</p>:<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>Agente {profile?.name??'general'}</span>
      {profile&&<><span>{profile.model} · {profile.effort}</span>
        <details><summary className="cursor-pointer">Herramientas autorizadas</summary>
          <p className="mt-1">{profile.tools.join(', ')||'Sin herramientas'}</p></details></>}
      <Link className="font-semibold text-[var(--brand)]" to="/ia/conocimientos/agentes" aria-disabled={disabled}>Administrar agentes</Link>
      <Link className="font-semibold text-[var(--brand)]" to="/ia?chat=new">Nuevo chat con otro agente</Link>
    </div>}
  </div>;
}
