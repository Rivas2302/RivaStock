// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect,it,vi } from 'vitest';
const mocks=vi.hoisted(()=>({rpc:vi.fn(),maybeSingle:vi.fn()}));
vi.mock('../../AuthContext',()=>({useAuth:()=>({ownerUid:'owner-test'})}));
vi.mock('../../lib/supabase',()=>({supabase:{from:()=>({select:()=>({eq:()=>({maybeSingle:mocks.maybeSingle})})})}}));
vi.mock('../../lib/omnichannel/api',()=>({rpc:mocks.rpc}));
import InternalAgents from './InternalAgents';
it('shows the configured attention agent and empty internal roster before opening the creation form',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  mocks.rpc.mockImplementation(async(name:string)=>name==='ai_agent_profile_manage'?{profiles:[],capabilities:[]}:name==='ai_agent_delegation_manage'?[]:'enabled');
  mocks.maybeSingle.mockResolvedValue({data:{agent_text_model:'codex-luna',suggestions_enabled:true,auto_reply_enabled:true,auto_scope_all:false}});
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  try{
    await act(async()=>root.render(<MemoryRouter><InternalAgents/></MemoryRouter>));
    expect(host.textContent).toContain('Atención al cliente');
    expect(host.textContent).toContain('GPT-6 Luna');
    expect(host.textContent).toContain('contactos seleccionados');
    expect(host.textContent).toContain('Todavía no tenés agentes internos');
    expect(host.querySelector('textarea')).toBeNull();
    const create=[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('Crear agente'))!;
    await act(async()=>create.click());
    expect(host.textContent).toContain('Configuración guiada');
    expect(host.querySelector('[aria-label="Respuesta para crear agente"]')).toBeTruthy();
    expect(mocks.rpc.mock.calls.every(([name,args])=>name!=='ai_agent_profile_manage'||args.p_action==='list')).toBe(true);
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.clearAllMocks();}
});
