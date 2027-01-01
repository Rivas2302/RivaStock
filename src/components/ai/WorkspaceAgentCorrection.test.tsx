// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceAgentCorrection from './WorkspaceAgentCorrection';

const {rpc}=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../lib/omnichannel/api',()=>({rpc}));

describe('internal agent corrections',()=>{
  let host:HTMLDivElement;
  let root:Root;
  const showModal=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal');
  const profile={id:'agent',name:'Inventario',goal:'Consultar productos',revision:2};
  beforeEach(()=>{
    Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
    Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.open=true;}});
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    rpc.mockReset();
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();
    if(showModal)Object.defineProperty(HTMLDialogElement.prototype,'showModal',showModal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal');});
  it('loads without writing and restores only after confirmation',async()=>{
    const saved={profile,history:[{id:'change',revision:2,previous_goal:'Anterior',next_goal:profile.goal}]};
    rpc.mockResolvedValueOnce(saved).mockResolvedValueOnce({profile:{...profile,goal:'Anterior',revision:3},history:[]});
    const onSaved=vi.fn();
    await act(async()=>root.render(<WorkspaceAgentCorrection chatId="chat" response="Respuesta" onClose={vi.fn()} onSaved={onSaved} onDiscuss={vi.fn()}/>));
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('ai_workspace_agent_correction',{p_action:'list',p_chat:'chat'});
    vi.spyOn(window,'confirm').mockReturnValue(true);
    const restore=[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('Restaurar objetivo'))!;
    await act(async()=>restore.click());
    expect(rpc).toHaveBeenLastCalledWith('ai_workspace_agent_correction',{
      p_action:'restore',p_chat:'chat',p_revision:2,p_goal:null,p_restore:'change',
    });
    expect(onSaved).toHaveBeenCalledOnce();
  });
  it('does not save when loading fails',async()=>{
    rpc.mockRejectedValueOnce(new Error('Sin permiso'));
    await act(async()=>root.render(<WorkspaceAgentCorrection chatId="chat" response="Respuesta" onClose={vi.fn()} onSaved={vi.fn()} onDiscuss={vi.fn()}/>));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Sin permiso');
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('opens Atención correction without loading or changing an internal agent',async()=>{
    await act(async()=>root.render(<WorkspaceAgentCorrection chatId="chat" response="Respuesta" attentionOnly
      onClose={vi.fn()} onSaved={vi.fn()} onDiscuss={vi.fn()} onTeachAttention={vi.fn()}/>));
    expect(host.textContent).toContain('Corregir para Atención');
    expect(host.textContent).toContain('Preparar enseñanza para Atención');
    expect(rpc).not.toHaveBeenCalled();
  });
});
