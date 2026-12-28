// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), remove: vi.fn(), handlers: new Map<string, (event: { new: Record<string, unknown> }) => void>(),
  state: undefined as undefined | ((status: string) => void),
}));
vi.mock('./api', () => ({ rpc: mocks.rpc }));
vi.mock('../supabase', () => ({
  supabase: {
    channel: () => {
      const channel = {
        on: (_type: string, spec: { table: string; filter: string }, fn: (event: { new: Record<string, unknown> }) => void) => {
          expect(spec.filter).toBe('owner_uid=eq.owner-1');
          mocks.handlers.set(spec.table, fn); return channel;
        },
        subscribe: (fn: (status: string) => void) => { mocks.state = fn; return channel; },
      };
      return channel;
    },
    removeChannel: mocks.remove,
  },
}));
import { useInboxLive } from './useInboxLive';

describe('inbox live synchronization', () => {
  let root: Root;
  let element: HTMLDivElement;
  let list: ReturnType<typeof vi.fn<() => Promise<void>>>, detail: ReturnType<typeof vi.fn<() => Promise<void>>>;
  function Probe({ selected = 'chat-1' }: { selected?: string }) {
    const status = useInboxLive(selected, list, detail);
    return <span>{status}</span>;
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    mocks.handlers.clear(); mocks.state = undefined;
    mocks.rpc.mockResolvedValue('owner-1');
    list = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    detail = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    element = document.createElement('div'); document.body.appendChild(element);
    root = createRoot(element);
  });
  afterEach(() => {
    act(() => root.unmount()); element.remove();
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
  });
  async function mount() {
    await act(async () => { root.render(<Probe/>); });
  }
  it('subscribes within the owner scope and reconciles after connection', async () => {
    await mount();
    expect(mocks.handlers.size).toBe(5);
    await act(async () => mocks.state?.('SUBSCRIBED'));
    expect(element.textContent).toBe('live');
    expect(list).toHaveBeenCalledTimes(1);
    expect(detail).toHaveBeenCalledTimes(1);
  });
  it('coalesces events and only refreshes the selected conversation detail', async () => {
    await mount(); await act(async () => mocks.state?.('SUBSCRIBED'));
    list.mockClear(); detail.mockClear();
    await act(async () => {
      mocks.handlers.get('omni_messages')?.({ new: { conversation_id: 'other' } });
      vi.advanceTimersByTime(150);
    });
    expect(list).toHaveBeenCalledTimes(1); expect(detail).not.toHaveBeenCalled();
    await act(async () => {
      mocks.handlers.get('omni_messages')?.({ new: { conversation_id: 'chat-1' } });
      mocks.handlers.get('omni_conversations')?.({ new: { id: 'chat-1' } });
      vi.advanceTimersByTime(150);
    });
    expect(list).toHaveBeenCalledTimes(2); expect(detail).toHaveBeenCalledTimes(1);
  });
  it('falls back to polling on connection errors and reconciles on return', async () => {
    await mount(); act(() => mocks.state?.('CHANNEL_ERROR'));
    expect(element.textContent).toBe('fallback');
    await act(async () => vi.advanceTimersByTime(8000));
    expect(list).toHaveBeenCalled();
    const before = list.mock.calls.length;
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(list).toHaveBeenCalledTimes(before + 1);
    await act(async () => mocks.state?.('SUBSCRIBED'));
    expect(element.textContent).toBe('live');
  });
  it('serializa lecturas simultáneas y vuelve a consultar al terminar', async () => {
    await mount();
    let finish!:()=>void;
    list.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    await act(async()=>mocks.state?.('SUBSCRIBED'));
    await act(async()=>{ window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); });
    expect(list).toHaveBeenCalledTimes(1);
    await act(async()=>finish());
    expect(list).toHaveBeenCalledTimes(2);
  });
  it('removes the channel and cancels pending work on unmount', async () => {
    await mount(); await act(async () => mocks.state?.('SUBSCRIBED'));
    act(() => mocks.handlers.get('omni_messages')?.({ new: { conversation_id: 'chat-1' } }));
    const before = list.mock.calls.length;
    act(() => root.unmount());
    expect(mocks.remove).toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(10000));
    expect(list).toHaveBeenCalledTimes(before);
    root = createRoot(element);
  });
});
