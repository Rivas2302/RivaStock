// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkspaceCorrectionProposal from './WorkspaceCorrectionProposal';

const {rpc}=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../lib/omnichannel/api',()=>({rpc}));
let host:HTMLDivElement;
let root:Root;
beforeEach(()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  host=document.createElement('div');document.body.append(host);root=createRoot(host);rpc.mockReset();
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
const button=(text:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent?.includes(text))!;
const proposal={kind:'goal' as const,scope:'Inventario',reason:'Consultar datos actuales',example:'Ver stock',
  previousGoal:'Consultar',proposedGoal:'Consultar stock actual'};

it('requires review and explicit approval before saving a matching revision',async()=>{
  rpc.mockResolvedValueOnce({profile:{goal:'Consultar',revision:3}}).mockResolvedValueOnce({});
  await act(async()=>root.render(<WorkspaceCorrectionProposal proposal={proposal} chatId="chat" messageId="message" canWrite/>));
  expect(rpc).not.toHaveBeenCalled();
  await act(async()=>button('Revisar propuesta').click());
  expect(button('Aprobar y guardar').disabled).toBe(true);
  await act(async()=>host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async()=>button('Aprobar y guardar').click());
  expect(rpc).toHaveBeenLastCalledWith('ai_workspace_agent_correction',{
    p_action:'save',p_chat:'chat',p_revision:3,p_goal:'Consultar stock actual',p_restore:null,
  });
});

it('refuses stale goals and keeps technical reports explicit',async()=>{
  rpc.mockResolvedValueOnce({profile:{goal:'Otro objetivo',revision:4}});
  await act(async()=>root.render(<WorkspaceCorrectionProposal proposal={proposal} chatId="chat" messageId="message" canWrite/>));
  await act(async()=>button('Revisar propuesta').click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain('cambió');
  expect(rpc).toHaveBeenCalledTimes(1);
  await act(async()=>root.render(<WorkspaceCorrectionProposal key="issue" proposal={{
    kind:'technical',scope:'Chat',reason:'Falla',example:'Abrir',reproduction:'Abrir chat',expected:'Carga',actual:'Error',
  }} chatId="chat" messageId="message" canWrite/>));
  await act(async()=>button('Revisar propuesta').click());
  expect(rpc).toHaveBeenCalledTimes(1);
  rpc.mockResolvedValueOnce('issue-id');
  await act(async()=>host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async()=>button('Registrar incidencia').click());
  expect(rpc).toHaveBeenLastCalledWith('ai_workspace_report_issue',expect.objectContaining({p_chat:'chat',p_message:'message',p_reproduction:'Abrir chat'}));
});
