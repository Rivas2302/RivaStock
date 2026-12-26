import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { channelAction, channelNames, operate, type Channel, type Connection } from '../../lib/omnichannel/api';

const channels: Channel[] = ['whatsapp','instagram','facebook'];
const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold dark:border-slate-600 disabled:opacity-50';

export default function ChannelsPanel() {
  const [connections,setConnections] = useState<Connection[]>([]);
  const [enabled,setEnabled] = useState(false);
  const [retention,setRetention] = useState(false);
  const [days,setDays] = useState(90);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [history, setHistory] = useState<Record<string, {conversations:string | null; messages:string | null}>>({});
  const refresh = useCallback(async () => {
    const [a,b] = await Promise.all([
      supabase.from('omni_connections').select('id,channel,label,status').order('updated_at',{ascending:false}),
      supabase.from('omni_settings').select('suggestions_enabled,retention_enabled,retention_days').maybeSingle(),
    ]);
    if (a.error || b.error) throw new Error('No se pudieron leer los canales. Verificá la migración de staging.');
    setConnections((a.data ?? []) as Connection[]);
    setEnabled(b.data?.suggestions_enabled === true);
    setRetention(b.data?.retention_enabled === true); setDays(b.data?.retention_days ?? 90);
  },[]);
  useEffect(() => { void refresh().catch(e => setNotice(e.message)); },[refresh]);
  async function run(fn: () => Promise<void>) {
    setBusy(true); setNotice('');
    try { await fn(); } catch (e) { setNotice(e instanceof Error ? e.message : 'No se pudo completar la operación.'); }
    finally { setBusy(false); }
  }
  function connect(channel: Channel, reconnectId?: string) {
    void run(async () => {
      if (!window.confirm(`¿Querés iniciar la conexión de ${channelNames[channel]} con Zernio? Revisá la cuenta y los permisos en el siguiente paso.`)) return;
      const result = await channelAction<{authUrl:string}>('connect',{channel,reconnectId});
      const url = new URL(result.authUrl);
      if (url.protocol !== 'https:') throw new Error('Enlace de conexión inválido.');
      window.location.assign(url.href);
    });
  }
  function importHistory(id: string) {
    void run(async () => {
      if (!history[id] && !window.confirm('¿Importar el historial de esta cuenta? No generará respuestas ni sugerencias.')) return;
      let cursor = history[id] ?? null, total = 0;
      for (let i=0;i<10;i++) {
        const result: {next:{conversations:string | null; messages:string | null} | null; imported:number} =
          await channelAction('history',{id,confirm:true,cursor});
        total += result.imported; cursor = result.next;
        const nextCursor = cursor;
        setHistory(previous => {
          const updated = {...previous};
          if (nextCursor) updated[id] = nextCursor; else delete updated[id];
          return updated;
        });
        if (!cursor) { setNotice(`Importación terminada. ${total} mensajes procesados en este lote.`); return; }
      }
      setNotice(`Se procesaron ${total} mensajes. Continuá la importación para seguir.`);
    });
  }
  return <section className="space-y-5 p-4 sm:p-6">
    <div><h2 className="text-xl font-bold">Canales</h2><p className="mt-1 text-sm text-slate-500">Conectá cuentas comerciales mediante Zernio. Cada negocio conserva sus propias conexiones.</p></div>
    {notice && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950">{notice}</p>}
    <button className={button} disabled={busy} onClick={() => void run(async () => {
      await channelAction('health'); setNotice('Conexión con Zernio verificada.');
    })}>Probar conexión Zernio</button>
    {channels.map(channel => <div key={channel} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">{channelNames[channel]}</h3>
        <button className={button} disabled={busy} onClick={() => connect(channel)}>Conectar cuenta</button>
      </div>
      {connections.filter(c => c.channel === channel).map(c => <div key={c.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>{c.label || channelNames[channel]} · {c.status === 'connected' ? 'Conectado' : c.status === 'reconnect' ? 'Requiere reconexión' : 'Desconectado'}</span>
        <div className="flex flex-wrap gap-2">
        {c.status !== 'connected' && <button className={button} disabled={busy} onClick={() => connect(channel,c.id)}>Reconectar</button>}
        {c.status === 'connected' && <button className={button} disabled={busy} onClick={() => importHistory(c.id)}>
          {history[c.id] ? 'Continuar historial' : 'Importar historial'}</button>}
        {c.status === 'connected' && <button className={button} disabled={busy} onClick={() => void run(async () => {
          if (!window.confirm('¿Desconectar esta cuenta de Zernio? Se conservará el historial local.')) return;
          await channelAction('disconnect',{id:c.id,confirm:true}); await refresh(); setNotice('Desconexión solicitada al proveedor.');
        })}>Desconectar</button>}
        </div>
      </div>)}
    </div>)}
    <button className={button} disabled={busy} onClick={() => void run(async () => {
      const result = await channelAction<{pending:number;failed:number}>('sync');
      await refresh();
      setNotice(result.failed ? 'Una conexión falló o venció. Revisá los permisos e iniciá una nueva conexión.'
        : result.pending ? 'Hay conexiones pendientes de autorización. Completá el proceso y volvé a sincronizar.' : 'Estado actualizado.');
    })}>Sincronizar conexiones</button>
    <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <label className="flex items-center gap-3 font-semibold"><input type="checkbox" checked={enabled} disabled={busy} onChange={e => {
        const value = e.target.checked;
        void run(async () => { await operate('settings',null,{enabled:value}); await refresh(); });
      }} /> Habilitar sugerencias de IA</label>
      <p className="mt-2 text-sm text-slate-500">Requiere el AI Bridge actualizado. Las respuestas siempre necesitan aprobación humana.</p>
    </div>
    <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <h3 className="font-semibold">Retención del historial</h3>
      <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={retention} onChange={e => setRetention(e.target.checked)}/> Habilitar eliminación por antigüedad</label>
      <label className="flex items-center gap-3 text-sm">Días <input className="w-24 rounded border p-2 dark:border-slate-600" type="number" min={7} max={3650} value={days} onChange={e => setDays(Number(e.target.value))}/></label>
      <button className={button} disabled={busy || !Number.isInteger(days) || days<7 || days>3650} onClick={() => {
        if (retention && !window.confirm('El proceso programado eliminará el historial que supere este plazo. ¿Guardar?')) return;
        void run(async () => { await operate('retention',null,{enabled:retention,days}); await refresh(); setNotice('Configuración guardada. La limpieza requiere el proceso programado.'); });
      }}>Guardar retención</button>
    </div>
    <Link className="text-sm font-semibold text-indigo-600" to="/omnichannel">Abrir bandeja</Link>
  </section>;
}
