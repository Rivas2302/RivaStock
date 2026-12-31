import AgentTrainingPanel from './AgentTrainingPanel';
import CustomerMemoryPanel from './CustomerMemoryPanel';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, ChevronDown, History, Inbox, Instagram, Link2, LoaderCircle,
  MessageCircle, Phone, PlugZap, RefreshCw, ShieldCheck, Sparkles, Unplug, Zap } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { channelAction, channelNames, operate, rpc, type Channel, type Connection } from '../../lib/omnichannel/api';

const channels: Channel[] = ['whatsapp', 'instagram', 'facebook'];
const descriptions: Record<Channel, string> = {
  whatsapp: 'Mensajes de WhatsApp Business',
  instagram: 'Mensajes directos de Instagram',
  facebook: 'Mensajes de tu página de Facebook',
};
const colors: Record<Channel, string> = {
  whatsapp: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  instagram: 'bg-pink-500/10 text-pink-700 dark:text-pink-400',
  facebook: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
};
const secondary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-raised)] px-3.5 py-2 text-sm font-semibold text-[var(--ink)] transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:cursor-not-allowed disabled:opacity-50';
const quiet = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink-subtle)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:cursor-not-allowed disabled:opacity-50';
const line = 'border-[var(--line)]';
type Notice = { text: string; error?: boolean };
type HistoryCursor = { conversations: string | null; messages: string | null };

function ChannelMark({ channel }: { channel: Channel }) {
  return <span aria-hidden="true" className={'relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ' + colors[channel]}>
    {channel === 'instagram' ? <Instagram size={23} strokeWidth={1.9} /> :
      channel === 'whatsapp' ? <>
        <MessageCircle size={24} strokeWidth={1.9} />
        <Phone size={11} strokeWidth={2.4} className="absolute rotate-[-12deg]" />
      </> : <>
        <MessageCircle size={24} strokeWidth={1.9} />
        <Zap size={12} fill="currentColor" strokeWidth={1.5} className="absolute" />
      </>}
  </span>;
}

function Status({ status }: { status: string }) {
  const connected = status === 'connected', reconnect = status === 'reconnect';
  return <span className={'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ' +
    (connected ? 'bg-[var(--success-surface)] text-[var(--success-ink)]' :
      reconnect ? 'bg-[var(--warning-surface)] text-[var(--warning-ink)]' : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]')}>
    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
    {connected ? 'Conectado' : reconnect ? 'Requiere reconexión' : 'Desconectado'}
  </span>;
}

function Switch({ checked, disabled, label, onChange }: {
  checked: boolean; disabled: boolean; label: string; onChange: (value: boolean) => void;
}) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
    onClick={() => onChange(!checked)}
    className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:opacity-50">
    <span aria-hidden="true" className={'relative inline-flex h-6 w-11 items-center rounded-full border transition-colors ' +
      (checked ? 'border-[var(--action-bg)] bg-[var(--action-bg)]' : 'border-[var(--line-strong)] bg-[var(--surface-muted)]')}>
      <span className={'h-4 w-4 rounded-full transition-transform motion-reduce:transition-none ' +
        (checked ? 'translate-x-6 bg-[var(--action-ink)]' : 'translate-x-1 bg-[var(--ink-muted)]')} />
    </span>
  </button>;
}

export default function ChannelsPanel() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [allChats, setAllChats] = useState(false);
  const [retention, setRetention] = useState(false);
  const [days, setDays] = useState(90);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [health, setHealth] = useState<'unknown' | 'ok' | 'error'>('unknown');
  const [history, setHistory] = useState<Record<string, HistoryCursor>>({});

  const refresh = useCallback(async () => {
    const [a, b] = await Promise.all([
      supabase.from('omni_connections').select('id,channel,label,status').order('updated_at', { ascending: false }),
      supabase.from('omni_settings').select('suggestions_enabled,auto_reply_enabled,auto_scope_all,retention_enabled,retention_days').maybeSingle(),
    ]);
    if (a.error || b.error) throw new Error('No se pudieron leer los canales. Volvé a intentar.');
    setConnections((a.data ?? []) as Connection[]);
    setEnabled(b.data?.suggestions_enabled === true);
    setAutomatic(b.data?.auto_reply_enabled === true);
    setAllChats(b.data?.auto_scope_all === true);
    setRetention(b.data?.retention_enabled === true);
    setDays(b.data?.retention_days ?? 90);
  }, []);
  useEffect(() => {
    void refresh().catch(e => setNotice({ text: e.message, error: true })).finally(() => setLoading(false));
  }, [refresh]);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setNotice(null);
    try { await fn(); }
    catch (e) { setNotice({ text: e instanceof Error ? e.message : 'No se pudo completar la operación.', error: true }); }
    finally { setBusy(false); }
  }
  function connect(channel: Channel, reconnectId?: string) {
    if (!window.confirm('¿Querés iniciar la conexión de ' + channelNames[channel] + ' con Zernio? Revisá la cuenta y los permisos en el siguiente paso.')) return;
    void run(async () => {
      const result = await channelAction<{ authUrl: string }>('connect', { channel, reconnectId });
      const url = new URL(result.authUrl);
      if (url.protocol !== 'https:') throw new Error('Enlace de conexión inválido.');
      window.location.assign(url.href);
    });
  }
  function importHistory(id: string) {
    if (!history[id] && !window.confirm('¿Importar el historial de esta cuenta? No generará respuestas ni sugerencias.')) return;
    void run(async () => {
      let cursor: HistoryCursor | null = history[id] ?? null, total = 0;
      for (let i = 0; i < 10; i++) {
        const result: { next: HistoryCursor | null; imported: number } = await channelAction('history', { id, confirm: true, cursor });
        total += result.imported; cursor = result.next;
        const next = cursor;
        setHistory(previous => {
          const updated = { ...previous };
          if (next) updated[id] = next; else delete updated[id];
          return updated;
        });
        if (!cursor) { setNotice({ text: 'Importación terminada. ' + total + ' mensajes procesados en este lote.' }); return; }
      }
      setNotice({ text: 'Se procesaron ' + total + ' mensajes. Podés continuar la importación.' });
    });
  }
  function disconnect(id: string) {
    if (!window.confirm('¿Desconectar esta cuenta de Zernio? Se conservará el historial local.')) return;
    void run(async () => {
      await channelAction('disconnect', { id, confirm: true }); await refresh();
      setNotice({ text: 'Desconexión solicitada al proveedor.' });
    });
  }
  const connectedCount = connections.filter(c => c.status === 'connected' && channels.includes(c.channel)).length;
  return <section className="mx-auto max-w-[88rem] space-y-6 text-[var(--ink)]" aria-labelledby="channels-title" aria-busy={busy || loading}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id="channels-title" className="text-2xl font-semibold tracking-tight">Canales</h2>
        <p className="mt-1 max-w-xl text-sm leading-relaxed text-[var(--ink-muted)]">
          Administrá las cuentas de mensajería de tu negocio.
        </p>
      </div>
      <Link to="/omnichannel" className={secondary}><Inbox size={16} aria-hidden="true" /> Abrir bandeja</Link>
    </header>

    {notice && <div role={notice.error ? 'alert' : 'status'}
      className={'flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ' +
        (notice.error ? 'border-[var(--danger-line)] bg-[var(--danger-surface)] text-[var(--danger-ink)]' :
          'border-[var(--success-line)] bg-[var(--success-surface)] text-[var(--success-ink)]')}>
      {notice.error ? <AlertCircle size={18} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={18} className="mt-0.5 shrink-0" />}
      <span>{notice.text}</span>
    </div>}

    <div className={'rounded-2xl border bg-[var(--surface)] ' + line}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <PlugZap size={21} aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">Zernio</h3>
              {health === 'ok' && <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--success-surface)] px-2.5 py-1 text-xs font-semibold text-[var(--success-ink)]"><CheckCircle2 size={13} aria-hidden="true" /> Verificado</span>}
              {health === 'error' && <span className="text-xs font-semibold text-[var(--danger-ink)]">Sin respuesta</span>}
            </div>
            <p className="text-sm text-[var(--ink-muted)]">Proveedor de conexión · {connectedCount} {connectedCount === 1 ? 'cuenta conectada' : 'cuentas conectadas'}</p>
          </div>
        </div>
        <button type="button" className={quiet} disabled={busy} onClick={() => void run(async () => {
          try { await channelAction('health'); setHealth('ok'); setNotice({ text: 'Conexión con Zernio verificada.' }); }
          catch (e) { setHealth('error'); throw e; }
        })}><Link2 size={16} aria-hidden="true" /> Probar conexión</button>
      </div>
    </div>

    <section aria-labelledby="accounts-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id="accounts-title" className="text-base font-semibold">Cuentas de mensajería</h3>
        <button type="button" className={quiet} disabled={busy || loading} onClick={() => void run(async () => {
          const result = await channelAction<{ pending: number; failed: number }>('sync');
          await refresh();
          setNotice(result.failed ? { text: 'Una conexión falló o venció. Revisá los permisos e iniciá una nueva conexión.', error: true }
            : result.pending ? { text: 'Hay conexiones pendientes de autorización. Completá el proceso y volvé a sincronizar.' }
            : { text: 'Estado actualizado.' });
        })}><RefreshCw size={16} className={busy ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" /> Sincronizar</button>
      </div>
      <div className={'divide-y overflow-hidden rounded-2xl border bg-[var(--surface)] ' + line + ' divide-[var(--line)]'}>
        {channels.map(channel => {
          const accounts = connections.filter(c => c.channel === channel);
          const single = accounts.length === 1 ? accounts[0] : null;
          const accountActions = (c: Connection) => c.status !== 'connected'
            ? <button type="button" className={quiet} disabled={busy} onClick={() => connect(channel, c.id)}>
                <Link2 size={15} aria-hidden="true" /> Reconectar
              </button>
            : <>
                <button type="button" className={quiet} disabled={busy} onClick={() => importHistory(c.id)}>
                  <History size={15} aria-hidden="true" /> {history[c.id] ? 'Continuar historial' : 'Importar historial'}
                </button>
                <button type="button" className={quiet} disabled={busy} onClick={() => disconnect(c.id)}>
                  <Unplug size={15} aria-hidden="true" /> Desconectar
                </button>
              </>;
          return <div key={channel} className="px-4 py-4 sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
              <div className="flex min-w-[12rem] flex-1 items-center gap-3">
                <ChannelMark channel={channel} />
                <div className="min-w-0">
                  <h4 className="font-semibold">{channelNames[channel]}</h4>
                  {single ? <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="break-words text-sm text-[var(--ink-subtle)]">{single.label || channelNames[channel]}</span>
                    <Status status={single.status} />
                  </div> : <p className="text-sm text-[var(--ink-muted)]">
                    {loading ? 'Cargando cuentas…' : accounts.length ? descriptions[channel] : 'Sin cuentas conectadas'}
                  </p>}
                </div>
              </div>
              <div className="flex max-w-full flex-wrap items-center gap-1 sm:gap-2">
                {single && accountActions(single)}
                <button type="button" className={secondary} disabled={busy || loading} onClick={() => connect(channel)}>
                  <Link2 size={15} aria-hidden="true" /> Conectar cuenta
                </button>
              </div>
            </div>
            {accounts.length > 1 && <div className="mt-3 space-y-2 sm:ml-14">
              {accounts.map(c => <div key={c.id} className={'flex flex-wrap items-center justify-between gap-2 border-t pt-2 ' + line}>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="break-words text-sm font-medium">{c.label || channelNames[channel]}</span>
                  <Status status={c.status} />
                </div>
                <div className="flex flex-wrap items-center gap-1">{accountActions(c)}</div>
              </div>)}
            </div>}
          </div>;
        })}
      </div>
      {loading && <p className="mt-3 flex items-center gap-2 text-sm text-[var(--ink-muted)]" role="status"><LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" /> Cargando cuentas…</p>}
    </section>

    <AgentTrainingPanel />
    <CustomerMemoryPanel />
    <section aria-labelledby="preferences-title" className="space-y-3">
      <h3 id="preferences-title" className="text-base font-semibold">Asistencia y privacidad</h3>
      <div className={'divide-y rounded-2xl border bg-[var(--surface)] ' + line + ' divide-[var(--line)]'}>
        <div className="flex items-start gap-3 px-4 py-4 sm:px-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><Sparkles size={20} aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <h4 className="font-semibold">Sugerencias de IA</h4>
            <p className="mt-1 text-sm leading-relaxed text-[var(--ink-muted)]">Genera respuestas con el catálogo y los conocimientos autorizados. Podés revisarlas manualmente o habilitar el envío automático.</p>
          </div>
          <Switch checked={enabled} disabled={busy || loading} label="Habilitar sugerencias de IA" onChange={value => void run(async () => {
            await operate('settings', null, { enabled: value }); await refresh();
          })} />
        </div>
        <div className="flex items-start gap-3 px-4 py-4 sm:px-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><Zap size={20} aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <h4 className="font-semibold">Respuestas automáticas</h4>
            <p className="mt-1 text-sm leading-relaxed text-[var(--ink-muted)]">Envía respuestas en las conversaciones habilitadas para IA. Podés activar el alcance global abajo. Tomar control detiene el envío automático de ese chat.</p>
          </div>
          <Switch checked={automatic} disabled={busy || loading} label="Enviar respuestas automáticamente" onChange={value => void run(async () => {
            await rpc('omni_auto_settings', { p_enabled: value }); await refresh();
          })} />
        </div>
        <div className="flex items-start gap-3 px-4 py-4 sm:px-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]"><Sparkles size={20} aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <h4 className="font-semibold">IA para todos los chats recibidos</h4>
            <p className="mt-1 text-sm leading-relaxed text-[var(--ink-muted)]">Activa el envío automático en los chats existentes y nuevos. Los chats tomados o asignados a una persona siguen bajo control humano hasta que habilites IA de nuevo.</p>
          </div>
          <Switch checked={allChats} disabled={busy || loading} label="IA para todos los chats recibidos" onChange={value => void run(async () => {
            await rpc('omni_auto_scope_settings', { p_enabled: value }); await refresh();
          })} />
        </div>
        <details className="group px-4 py-4 sm:px-5">
          <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-muted)] text-[var(--ink-subtle)]"><ShieldCheck size={20} aria-hidden="true" /></span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">Retención del historial</span>
              <span className="block text-sm text-[var(--ink-muted)]">{retention ? 'Eliminación por antigüedad habilitada' : 'Eliminación por antigüedad deshabilitada'}</span>
            </span>
            <ChevronDown size={18} aria-hidden="true" className="shrink-0 text-[var(--ink-muted)] transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-4 space-y-3 sm:ml-14">
            <label className="flex items-center gap-3 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={retention} disabled={busy} onChange={e => setRetention(e.target.checked)} />
              Habilitar eliminación por antigüedad
            </label>
            <label className="flex items-center gap-3 text-sm">Días
              <input className="w-24 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-raised)] px-3 py-2" type="number"
                min={7} max={3650} value={days} disabled={busy} onChange={e => setDays(Number(e.target.value))} />
            </label>
            <button type="button" className={secondary} disabled={busy || !Number.isInteger(days) || days < 7 || days > 3650} onClick={() => {
              if (retention && !window.confirm('El proceso programado eliminará el historial que supere este plazo. ¿Guardar?')) return;
              void run(async () => {
                await operate('retention', null, { enabled: retention, days }); await refresh();
                setNotice({ text: 'Configuración guardada. La limpieza requiere el proceso programado.' });
              });
            }}>Guardar retención</button>
          </div>
        </details>
      </div>
    </section>
  </section>;
}
