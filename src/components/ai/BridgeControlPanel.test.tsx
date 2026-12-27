import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import BridgeControlPanel from './BridgeControlPanel';
import type { AIBridgeStatus } from '../../lib/aiBridge';

vi.mock('../../lib/aiBridge', () => ({ requestAIBridgeControl: vi.fn() }));

const status: AIBridgeStatus = {
  state: 'busy', last_seen_at: new Date().toISOString(), paired: true, legacy: false,
  device: { id: 'device', name: 'PC' },
  control: {
    state: 'connected', version: '2.2.0', reportedAt: new Date().toISOString(),
    profile: 'balanced', autoUpdate: true, pending: false, signedUpdates: false,
  },
};
const refresh = async () => {};

describe('BridgeControlPanel', () => {
  it('shows real status and explains unsigned updates', () => {
    const html = renderToStaticMarkup(<BridgeControlPanel status={status} canWrite refresh={refresh}/>);
    expect(html).toContain('Ocupada');
    expect(html).toContain('2.2.0');
    expect(html).toContain('Sin datos');
    expect(html).toContain('requiere un paquete con clave de firma');
    expect(html).toContain('Detener Bridge');
    expect(html).toContain('RivaStock AI Bridge - Desinstalar');
  });
  it('hides controls for an older worker and disables stale controls', () => {
    expect(renderToStaticMarkup(<BridgeControlPanel status={{ ...status, control: null }} canWrite refresh={refresh}/>)).toBe('');
    const stale = { ...status, control: { ...status.control!, reportedAt: '2020-01-01T00:00:00Z' } };
    expect(renderToStaticMarkup(<BridgeControlPanel status={stale} canWrite refresh={refresh}/>)).toContain('disabled');
  });
});
