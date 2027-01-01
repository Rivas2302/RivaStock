// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), draft:vi.fn() }));
vi.mock('../../lib/omnichannel/api', () => ({ rpc: (name:string,args:unknown) =>
  name==='ai_training_draft_manage' ? mocks.draft(args) : mocks.rpc(name,args) }));
import AgentTrainingChat from './AgentTrainingChat';

let root: Root;
let element: HTMLDivElement;
beforeEach(() => {
  mocks.draft.mockResolvedValue({text:'',replace_id:null,revision:0});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
});

it('recovers the private draft when the training chat opens',async()=>{
  mocks.rpc.mockResolvedValueOnce([]);
  mocks.draft.mockResolvedValue({text:'Enseñanza sin terminar',replace_id:null,revision:4});
  await act(async()=>root.render(<MemoryRouter><AgentTrainingChat/></MemoryRouter>));
  expect((element.querySelector('[aria-label="Mensaje de entrenamiento"]') as HTMLTextAreaElement).value)
    .toBe('Enseñanza sin terminar');
  expect(mocks.draft).toHaveBeenCalledWith({p_source:null});
});

it('keeps an existing draft until the correction from the chat is explicitly incorporated',async()=>{
  mocks.rpc.mockResolvedValueOnce([]);
  mocks.draft.mockResolvedValue({text:'Borrador existente',replace_id:null,revision:4});
  await act(async()=>root.render(<MemoryRouter><AgentTrainingChat initialMessage="Corrección revisada"/></MemoryRouter>));
  const input=element.querySelector('[aria-label="Mensaje de entrenamiento"]') as HTMLTextAreaElement;
  expect(input.value).toBe('Borrador existente');
  const append=[...element.querySelectorAll('button')].find(b=>b.textContent?.includes('Incorporar corrección de este chat'));
  expect(append).toBeTruthy();
  await act(async()=>append!.click());
  expect(input.value).toBe('Borrador existente\nCorrección revisada');
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('requires explicit approval before a proposed teaching becomes active', async () => {
  const turn = { id: 'one', instruction: 'Ofrecé retiro', reply: 'Preparé una propuesta.',
    proposal: 'Ofrecer retiro en el local', status: 'proposed', replaces_id: null };
  mocks.rpc.mockResolvedValueOnce([turn]).mockResolvedValueOnce([{ ...turn, status: 'approved' }]);
  await act(async () => root.render(<MemoryRouter><AgentTrainingChat/></MemoryRouter>));
  expect(element.textContent).toContain('Enseñanza propuesta');
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  const approve = Array.from(element.querySelectorAll('button')).find(b => b.textContent?.includes('Aprobar'));
  expect(approve).toBeTruthy();
  await act(async () => approve!.click());
  expect(mocks.rpc).toHaveBeenLastCalledWith('omni_training_manage', { p_action: 'approve', p_text: null, p_id: 'one' });
  expect(element.textContent).toContain('Activa');
});

it('restores a historical rule as a proposal without approving it', async () => {
  const turn = { id: 'old', instruction: 'Regla anterior', reply: null,
    proposal: 'Ofrecer retiro', status: 'superseded', replaces_id: null };
  mocks.rpc.mockResolvedValueOnce([turn]).mockResolvedValueOnce([turn, {
    ...turn, id: 'restored', status: 'proposed',
  }]);
  await act(async () => root.render(<MemoryRouter><AgentTrainingChat/></MemoryRouter>));
  const restore = Array.from(element.querySelectorAll('button')).find(b => b.textContent?.includes('Restaurar como propuesta'));
  expect(restore).toBeTruthy();
  await act(async () => restore!.click());
  expect(mocks.rpc).toHaveBeenLastCalledWith('omni_training_manage', { p_action: 'restore', p_text: null, p_id: 'old' });
  expect(element.textContent).toContain('Enseñanza propuesta');
});

it('opens an editable proposal and cancels without writing', async () => {
  mocks.rpc.mockResolvedValueOnce([{ id: 'one', instruction: 'Retiro', reply: null,
    proposal: 'Ofrecer retiro', status: 'proposed', replaces_id: null }]);
  await act(async () => root.render(<MemoryRouter><AgentTrainingChat/></MemoryRouter>));
  const edit = Array.from(element.querySelectorAll('button')).find(b => b.textContent?.includes('Editar'));
  await act(async () => edit!.click());
  expect((element.querySelector('[aria-label="Editar propuesta"]') as HTMLTextAreaElement).value).toBe('Ofrecer retiro');
  const cancel = Array.from(element.querySelectorAll('button')).find(b => b.textContent === 'Cancelar');
  await act(async () => cancel!.click());
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});

it('approves with the device time converted to an explicit timestamp', async () => {
  const turn = { id: 'one', instruction: 'Retiro', reply: null, proposal: 'Ofrecer retiro',
    status: 'proposed', replaces_id: null };
  const expiry = '2099-01-01T12:00';
  mocks.rpc.mockResolvedValueOnce([turn]).mockResolvedValueOnce([{ ...turn, status: 'approved',
    expires_at: new Date(expiry).toISOString() }]);
  await act(async () => root.render(<MemoryRouter><AgentTrainingChat/></MemoryRouter>));
  const input = element.querySelector('input[type="datetime-local"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, expiry);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const approve = Array.from(element.querySelectorAll('button')).find(b => b.textContent?.includes('Aprobar'));
  await act(async () => approve!.click());
  expect(mocks.rpc).toHaveBeenLastCalledWith('ai_teaching_approve_until', {
    p_id: 'one', p_expires_at: new Date(expiry).toISOString(),
  });
  expect(element.textContent).toContain('Activa · vence el');
});
