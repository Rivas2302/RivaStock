import { useEffect, useRef, useState } from 'react';
import { CircleHelp, Loader2, RefreshCw } from 'lucide-react';
import { checkPublishedBridgeRelease, compareBridgeVersions, type BridgeReleaseCheck } from '../../lib/bridgeReleaseCheck';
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

async function sendWithDeadline<T>(request: Promise<T>): Promise<T> {
  let timeout: number | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timeout = window.setTimeout(() => reject(new Error('No se pudo confirmar el envío. Revisá el estado antes de repetir.')), 15000);
      }),
    ]);
  } finally { window.clearTimeout(timeout); }
}

export default function BridgeControlPanel({ status, canWrite, refresh }: {
  status: AIBridgeStatus | null; canWrite: boolean; refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<BridgeReleaseCheck | null>(null);
  const [checkError, setCheckError] = useState('');
  const checkController = useRef<AbortController | null>(null);
  useEffect(() => () => checkController.current?.abort(), []);
  const control = status?.control;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!control?.pending) return;
    let active = true;
    let inFlight = false;
    const poll = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      try { await refreshRef.current(); } catch { /* The regular status poll can recover. */ }
      finally { inFlight = false; }
    };
    const timer = window.setInterval(() => void poll(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [control?.pending]);
  if (!control?.reportedAt || !status?.device) return null;
  const fresh = Date.now() - Date.parse(control.reportedAt) < 180000;
  const disabled = !canWrite || !fresh || busy || control.pending || checking;
  const validCheckResult = checkResult?.installedVersion === control.version ? checkResult : null;
  const candidateVersion = validCheckResult ? validCheckResult.version : control.availableVersion;
  let availableVersion: string | null = null;
  let reportedCurrent = validCheckResult?.state === 'current';
  if (control.version && candidateVersion) {
    try {
      const comparison = compareBridgeVersions(candidateVersion, control.version);
      if (comparison > 0) availableVersion = candidateVersion;
      else reportedCurrent = true;
    } catch { /* Ignore invalid or incomplete version reports. */ }
  }
  const send = async (action: AIBridgeControlAction, value?: string | boolean) => {
    setBusy(true); setNotice('');
    try {
      await sendWithDeadline(requestAIBridgeControl(status.device!.id, action, value));
      setNotice('Solicitud enviada al Bridge.');
      let timeout: number | undefined;
      try {
        await Promise.race([
          refreshRef.current(),
          new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error('timeout')), 8000); }),
        ]);
      } catch {
        setNotice('Solicitud enviada. No se pudo actualizar el estado de la PC.');
      } finally { window.clearTimeout(timeout); }
    } catch (error) { setNotice(error instanceof Error ? error.message : 'No se pudo enviar el control.'); }
    finally { setBusy(false); }
  };
  const checkForUpdates = async () => {
    if (!control.version || checkController.current) return;
    const controller = new AbortController();
    checkController.current = controller;
    setChecking(true);
    setCheckResult(null);
    setCheckError('');
    setNotice('');
    try {
      const result = await checkPublishedBridgeRelease(control.version, controller.signal);
      if (!controller.signal.aborted) setCheckResult(result);
    } catch {
      if (!controller.signal.aborted) setCheckError('No se pudo verificar la versión publicada. Revisá la conexión y volvé a intentar.');
    } finally {
      if (checkController.current === controller) checkController.current = null;
      if (!controller.signal.aborted) setChecking(false);
    }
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
        ['Versión disponible', availableVersion ?? (reportedCurrent ? 'Al día' : 'Sin versión nueva informada')],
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
      <button className={button + ' inline-flex items-center gap-2'} disabled={checking || !control.version} onClick={() => void checkForUpdates()}>
        {checking ? <Loader2 size={16} className="animate-spin"/> : <RefreshCw size={16}/>}
        {checking ? 'Buscando actualizaciones…' : 'Buscar actualizaciones'}</button>
      <button className={button} disabled={disabled || !control.signedUpdates || !availableVersion}
        onClick={() => void send('update')}>Actualizar ahora</button>
      <button className={button} disabled={disabled || !availableVersion}
        onClick={() => void send('defer')}>Posponer 24 h</button>
      <button className={button} disabled={disabled} onClick={() => void send('diagnose')}>Diagnóstico</button>
      <button className={button} onClick={download}>Descargar diagnóstico y eventos</button>
    </div>
    {control.pending && <p role="status" className="rounded-lg bg-[var(--surface-muted)] p-3 text-sm text-[var(--ink-muted)]">
      Esperando confirmación de la PC. Los controles se habilitan al recibirla y puede demorar alrededor de un minuto.
    </p>}
    {!canWrite && <p className="text-sm text-[var(--ink-muted)]">Tu cuenta no tiene permiso para enviar controles al Bridge.</p>}
    {(checking || validCheckResult || checkError || availableVersion || reportedCurrent) && <p role="status" aria-live="polite"
      className="flex items-center gap-2 rounded-lg bg-[var(--surface-muted)] p-3 text-sm text-[var(--ink)]">
      {checking ? <Loader2 size={16} className="shrink-0 animate-spin"/> : <CircleHelp size={16} className="shrink-0"/>}
      {checking ? 'Buscando actualizaciones en segundo plano…' : checkError || (availableVersion
        ? 'Hay una versión disponible: ' + availableVersion + '.' : 'Tu Bridge está actualizado.')}
    </p>}
    <p className="text-xs text-[var(--ink-muted)]">{control.autoUpdate
      ? 'La instalación automática está habilitada. El Bridge revisa aproximadamente cada 6 horas e instala versiones firmadas cuando puede hacerlo de forma segura.'
      : 'La instalación automática está desactivada. Podés habilitarla con la casilla de arriba.'}</p>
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
