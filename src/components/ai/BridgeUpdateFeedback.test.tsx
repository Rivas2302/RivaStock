// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AIBridgeStatus } from '../../lib/aiBridge';

const mocks = vi.hoisted(() => ({ check: vi.fn(), control: vi.fn() }));
vi.mock('../../lib/bridgeReleaseCheck', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/bridgeReleaseCheck')>(), checkPublishedBridgeRelease: mocks.check,
}));
vi.mock('../../lib/aiBridge', () => ({ requestAIBridgeControl: mocks.control }));
import BridgeControlPanel from './BridgeControlPanel';

const status: AIBridgeStatus = {
  state: 'idle', last_seen_at: null, paired: true, legacy: false, device: { id: 'device', name: 'PC' },
  control: { version: '2.4.35', reportedAt: new Date().toISOString(), profile: 'balanced',
    autoUpdate: true, signedUpdates: true, pending: false },
};
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('shows background progress and enables installation for a verified newer release', async () => {
  let finish!: (value: { installedVersion: string; state: 'available'; version: string }) => void;
  mocks.check.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BridgeControlPanel status={status} canWrite refresh={async () => {}}/>));
    const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
    await act(async () => button('Buscar actualizaciones').click());
    expect(container.textContent).toContain('Buscando actualizaciones en segundo plano');
    await act(async () => finish({ installedVersion: '2.4.35', state: 'available', version: '2.4.36' }));
    expect(container.textContent).toContain('Hay una versión disponible: 2.4.36');
    expect(button('Actualizar ahora').disabled).toBe(false);
    expect(mocks.control).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it.each([
  ['current', 'Tu Bridge está actualizado.'],
  ['failed', 'No se pudo verificar la versión publicada.'],
] as const)('shows the %s outcome', async (outcome, message) => {
  mocks.check.mockReset();
  if (outcome === 'failed') mocks.check.mockRejectedValue(new Error('network'));
  else mocks.check.mockResolvedValue({ installedVersion: '2.4.35', state: 'current', version: '2.4.35' });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BridgeControlPanel status={status} canWrite refresh={async () => {}}/>));
    const button = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('Buscar actualizaciones'))!;
    await act(async () => button.click());
    expect(container.textContent).toContain(message);
  } finally { await act(async () => root.unmount()); }
});

it('treats the installed version as current even when the PC reports it as available', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BridgeControlPanel status={{ ...status, control: {
      ...status.control!, availableVersion: '2.4.35',
    } }} canWrite refresh={async () => {}}/>));
    expect(container.textContent).toContain('Tu Bridge está actualizado.');
    expect(container.textContent).not.toContain('Hay una versión disponible');
    const update = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('Actualizar ahora'))!;
    expect(update.disabled).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it('keeps the local update check available while a remote command is pending', async () => {
  mocks.check.mockResolvedValue({ installedVersion: '2.4.35', state: 'current', version: '2.4.35' });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BridgeControlPanel status={{ ...status, control: {
      ...status.control!, pending: true,
    } }} canWrite refresh={async () => {}}/>));
    const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
    expect(button('Buscar actualizaciones').disabled).toBe(false);
    expect(button('Pausar').disabled).toBe(true);
    expect(container.textContent).toContain('Esperando confirmación de la PC');
    await act(async () => button('Buscar actualizaciones').click());
    expect(mocks.check).toHaveBeenCalledWith('2.4.35', expect.any(AbortSignal));
    expect(container.textContent).toContain('Tu Bridge está actualizado.');
  } finally { await act(async () => root.unmount()); }
});

it('does not leave controls locked when the request never returns', async () => {
  vi.useFakeTimers();
  mocks.control.mockReturnValue(new Promise(() => {}));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BridgeControlPanel status={status} canWrite refresh={async () => {}}/>));
    const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
    await act(async () => button('Pausar').click());
    expect(button('Buscar actualizaciones').disabled).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(15001); });
    expect(container.textContent).toContain('No se pudo confirmar el envío');
    expect(button('Pausar').disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});
