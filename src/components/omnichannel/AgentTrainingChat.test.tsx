// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../lib/omnichannel/api', () => ({ rpc: mocks.rpc }));
import AgentTrainingChat from './AgentTrainingChat';

let root: Root;
let element: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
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
  await act(async () => root.render(<AgentTrainingChat/>));
  expect(element.textContent).toContain('Enseñanza propuesta');
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  const approve = Array.from(element.querySelectorAll('button')).find(b => b.textContent?.includes('Aprobar'));
  expect(approve).toBeTruthy();
  await act(async () => approve!.click());
  expect(mocks.rpc).toHaveBeenLastCalledWith('omni_training_manage', { p_action: 'approve', p_text: null, p_id: 'one' });
  expect(element.textContent).toContain('Activa');
});
