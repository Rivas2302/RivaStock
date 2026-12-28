import { useState } from 'react';
import type { AIBridgeStatus } from '../../lib/aiBridge';

function duration(minutes: number | null): string {
  if (!minutes) return 'Ventana informada por Codex';
  if (minutes % 1440 === 0) return (minutes / 1440) + ' días';
  if (minutes % 60 === 0) return (minutes / 60) + ' horas';
  return minutes + ' minutos';
}

export default function CodexUsagePanel({ status }: { status: AIBridgeStatus }) {
  const [copyState, setCopyState] = useState('');
  const usage = status.codex_usage;
  const version = status.control?.version;
  const path = usage && version && /^\d+\.\d+\.\d+$/.test(version)
    ? '%LOCALAPPDATA%\\RivaStock\\AI-Bridge\\versions\\' + version + '\\windows\\manage-codex-account.bat' : null;
  const copy = async () => {
    if (!path) return;
    try { await navigator.clipboard.writeText(path); setCopyState('Ruta copiada. Abrí Win + R, pegala y presioná Enter.'); }
    catch { setCopyState('No se pudo copiar. Podés seleccionar la ruta que aparece abajo.'); }
  };
  const report = usage?.report;
  const stale = usage && (status.state === 'offline' || Date.now() - Date.parse(usage.checked_at) > 20 * 60_000);
  return <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 shadow-sm">
    <div>
      <h4 className="font-bold">Cuenta y uso de Codex</h4>
      <p className="mt-1 text-xs text-[var(--ink-muted)]">Información informada por Codex en la PC vinculada.</p>
    </div>
    {!report ? <p className="text-sm text-[var(--ink-muted)]">Todavía no hay datos. Actualizá el Bridge y mantené la PC conectada.</p> : <>
      <div className="space-y-1 text-sm">
        <p className="break-all font-semibold">{report.state === 'chatgpt' ? report.email || 'Correo no informado'
          : report.state === 'signed_out' ? 'Sin sesión de Codex' : report.state === 'api_key' ? 'Sesión con clave API' : 'Cuenta no disponible'}</p>
        {report.plan && <p className="text-[var(--ink-muted)]">Plan informado {report.plan}</p>}
        <p className="text-xs text-[var(--ink-muted)]">Consultado {new Date(usage!.checked_at).toLocaleString('es-AR')}{stale ? ' · Datos anteriores' : ''}</p>
      </div>
      {report.windows.length ? <div className="space-y-3">
        {report.windows.map((w, i) => <div key={i} className="space-y-1.5">
          <div className="flex flex-wrap justify-between gap-2 text-sm"><span>{duration(w.window_minutes)}</span><strong>{Math.round(100 - w.used_percent)}% restante</strong></div>
          <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-muted)]" role="progressbar"
            aria-label={'Uso de ' + duration(w.window_minutes)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(w.used_percent)}>
            <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: Math.round(w.used_percent) + '%' }}/>
          </div>
          {w.resets_at && <p className="text-xs text-[var(--ink-muted)]">Reinicio {new Date(w.resets_at * 1000).toLocaleString('es-AR')}</p>}
        </div>)}
      </div> : <p className="text-xs text-[var(--ink-muted)]">Codex no informó ventanas de uso disponibles.</p>}
      {report.allowed === false && <p className="text-sm text-amber-700 dark:text-amber-300">Codex informó que el uso incluido no está habilitado actualmente.</p>}
    </>}
    <details className="rounded-lg bg-[var(--surface-muted)] p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Cambiar cuenta de Codex</summary>
      <div className="mt-3 space-y-2 text-xs leading-5">
        {path ? <>
          <p>En la PC vinculada, copiá la ruta, abrí Windows + R y pegala. El asistente espera las tareas activas y abre el inicio de sesión.</p>
          <button type="button" onClick={() => void copy()} className="rounded-lg border border-[var(--line)] px-3 py-2 font-semibold">Copiar ruta del asistente</button>
          <code className="block select-all break-all">{path}</code>
          {copyState && <p role="status">{copyState}</p>}
        </> : <p>El asistente estará disponible después de actualizar el Bridge.</p>}
        <p>Elegí la cuenta deseada en el navegador. Los chats anteriores pueden requerir una nueva sesión de Codex.</p>
      </div>
    </details>
  </section>;
}
