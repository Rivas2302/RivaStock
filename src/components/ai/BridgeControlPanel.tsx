import { useState } from 'react';
import { requestAIBridgeControl, type AIBridgeControlAction, type AIBridgeProfile, type AIBridgeStatus } from '../../lib/aiBridge';

const profiles: Array<[AIBridgeProfile, string]> = [
  ['savings', 'Ahorro'], ['balanced', 'Equilibrado'], ['performance', 'Rendimiento'],
];
const states = {
  connected: 'Conectada', paused: 'Pausada', updating: 'Actualizando',
  attention: 'Requiere atención', reconnecting: 'Reconectando',
};
const button = 'rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50';
const size = (bytes?: number | null) => bytes == null ? 'Sin datos' : Math.round(bytes / 1024 / 1024) + ' MB';

export default function BridgeControlPanel({ status, canWrite, refresh }: {
  status: AIBridgeStatus | null; canWrite: boolean; refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const control = status?.control;
  if (!control?.reportedAt || !status?.device) return null;
  const fresh = Date.now() - Date.parse(control.reportedAt) < 180000;
  const disabled = !canWrite || !fresh || busy || control.pending;
  const send = async (action: AIBridgeControlAction, value?: string | boolean) => {
    setBusy(true); setNotice('');
    try {
      await requestAIBridgeControl(status.device!.id, action, value);
      setNotice('Solicitud enviada al Bridge.');
      await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'No se pudo enviar el control.'); }
    finally { setBusy(false); }
  };
  const download = () => {
    const blob = new Blob([JSON.stringify(control, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'diagnostico-rivastock-bridge.json'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  return <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 md:p-6">
    <div>
      <h4 className="text-lg font-bold">Control del Bridge</h4>
      <p className="mt-1 text-sm text-[var(--ink-muted)]">{fresh
        ? control.state === 'connected' && status.state === 'busy' ? 'Ocupada' : states[control.state ?? 'reconnecting']
        : 'Sin comunicación reciente'}</p>
    </div>
    <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
      {[
        ['Versión instalada', control.version ?? 'Sin datos'],
        ['Versión disponible', control.availableVersion ?? 'Sin actualización informada'],
        ['CPU del worker', control.cpuPercent == null ? 'Sin datos' : control.cpuPercent.toFixed(2) + ' %'],
        ['Memoria del worker', size(control.memoryBytes)],
        ['Disco libre', size(control.freeBytes)],
        ['Tiempo activo', control.uptimeSeconds == null ? 'Sin datos' : Math.floor(control.uptimeSeconds / 60) + ' min'],
        ['Tareas pendientes', control.pendingTasks == null ? 'Sin datos' : String(control.pendingTasks)],
      ].map(([label, value]) => <div key={label} className="rounded-lg bg-[var(--surface-muted)] p-3">
        <dt className="text-xs text-[var(--ink-muted)]">{label}</dt><dd className="mt-1 break-words font-semibold">{value}</dd>
      </div>)}
    </dl>
    <div className="flex flex-wrap items-center gap-3">
      <label className="text-sm font-semibold">Perfil de recursos{' '}
        <select className="ml-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2" value={control.profile}
          disabled={disabled} onChange={event => void send('profile', event.target.value)}>
          {profiles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={control.autoUpdate && Boolean(control.signedUpdates)} disabled={disabled || !control.signedUpdates}
          onChange={event => void send('auto', event.target.checked)}/> Actualizaciones automáticas
      </label>
    </div>
    {!control.signedUpdates && <p className="text-sm text-[var(--ink-muted)]">La actualización automática requiere un paquete con clave de firma configurada.</p>}
    <div className="flex flex-wrap gap-2">
      <button className={button} disabled={disabled} onClick={() => void send(control.state === 'paused' ? 'resume' : 'pause')}>
        {control.state === 'paused' ? 'Reanudar' : 'Pausar'}</button>
      <button className={button} disabled={disabled} onClick={() => void send('restart')}>Reiniciar</button>
      <button className={button} disabled={disabled} onClick={() => void send('stop')}>Detener Bridge</button>
      <button className={button} disabled={disabled} onClick={() => void send('check')}>Buscar actualizaciones</button>
      <button className={button} disabled={disabled || !control.signedUpdates || !control.availableVersion}
        onClick={() => void send('update')}>Actualizar ahora</button>
      <button className={button} disabled={disabled || !control.availableVersion}
        onClick={() => void send('defer')}>Posponer 24 h</button>
      <button className={button} disabled={disabled} onClick={() => void send('diagnose')}>Diagnóstico</button>
      <button className={button} onClick={download}>Descargar diagnóstico y eventos</button>
    </div>
    {notice && <p role="status" className="text-sm text-[var(--ink-muted)]">{notice}</p>}
    {control.deferredUntil && Date.parse(control.deferredUntil) > Date.now()
      && <p className="text-sm text-[var(--ink-muted)]">Actualización pospuesta hasta {new Date(control.deferredUntil).toLocaleString('es-AR')}.</p>}
    {!!control.history?.length && <details className="text-sm">
      <summary className="cursor-pointer font-semibold">Historial de actualizaciones</summary>
      <ul className="mt-2 space-y-1">
        {control.history.map((entry, index) => <li key={entry.at + index}>
          {entry.version} · {entry.result === 'installed' ? 'Instalada' : 'Versión anterior restaurada'} · {new Date(entry.at).toLocaleString('es-AR')}
        </li>)}
      </ul>
    </details>}
    <p className="break-words text-xs text-[var(--ink-muted)]">
      Para desinstalar, abrí Inicio y buscá “RivaStock AI Bridge - Desinstalar”. Los chats de RivaStock quedan en la nube;
      la segunda confirmación permite borrar también las sesiones y credenciales locales del proveedor.
    </p>
  </section>;
}
