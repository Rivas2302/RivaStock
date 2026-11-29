import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Download, Eye, FileSpreadsheet, FilterX, History, Search, SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../AuthContext';
import Modal from '../components/Modal';
import Pagination from '../components/Pagination';
import { formatAuditEventTimestamp, getAuditEventDate } from '../lib/auditEvent';
import { formatAuditFieldLabel, getAuditDetailRows, getAuditSnapshots, formatAuditValue } from '../lib/auditDetails';
import { exportWorkbookToExcel, exportToPDF } from '../lib/exportUtils';
import {
  getAuditEventFacets,
  loadAllAuditEvents,
  loadAuditEventDetails,
  searchAuditEvents,
  type AuditEventFacet,
  type AuditTrailEvent,
  type AuditTrailFilters,
} from '../lib/auditTrail';

const ENTITY_LABELS: Record<string, string> = {
  products: 'Producto',
  sales: 'Venta',
  cash_flow: 'Caja',
  customer_transactions: 'Movimiento de cliente',
  stock_intakes: 'Ingreso de mercadería',
  cash_closing: 'Cierre de caja',
  cash_closings: 'Cierre de caja',
};

const ACTION_LABELS: Record<string, string> = {
  insert: 'Creado',
  update: 'Modificado',
  delete: 'Eliminado',
  cash_closing_created: 'Cierre registrado',
};

const PAGE_SIZE = 50;
const EMPTY_FILTERS: AuditTrailFilters = {
  search: '', entityType: '', action: '', actorUid: '', from: null, to: null,
};

type PeriodPreset = 'history' | 'today' | 'week' | 'month' | 'custom';
type ExportFormat = 'pdf' | 'excel';
type ExportScope = 'selected' | 'filtered' | 'full';

function localDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function dateInputToIso(value: string, nextDay = false): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + (nextDay ? 1 : 0)).toISOString();
}

function getPeriodBounds(
  period: PeriodPreset,
  customFrom: string,
  customTo: string,
  now = new Date(),
): { from: string | null; to: string | null; label: string; invalid: boolean } {
  if (period === 'history') return { from: null, to: null, label: 'Historial completo', invalid: false };
  if (period === 'custom') {
    const from = customFrom ? dateInputToIso(customFrom) : null;
    const to = customTo ? dateInputToIso(customTo, true) : null;
    return {
      from,
      to,
      label: [
        customFrom ? dateLabel(new Date(`${customFrom}T12:00:00`)) : null,
        customTo ? dateLabel(new Date(`${customTo}T12:00:00`)) : null,
      ].filter(Boolean).join(' – ') || 'Período personalizado',
      invalid: Boolean((customFrom && !from) || (customTo && !to) || (customFrom && customTo && customFrom > customTo)),
    };
  }

  let start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let label = 'Hoy';
  if (period === 'week') {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    label = 'Esta semana';
  } else if (period === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
    label = 'Este mes';
  }
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString(), label, invalid: false };
}

function dateLabel(value: Date): string {
  return new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(value);
}

function formatActualDateRange(range: { from: string | null; to: string | null }): string {
  if (!range.from || !range.to) return 'Sin eventos';
  return `${dateLabel(new Date(range.from))} – ${dateLabel(new Date(range.to))}`;
}

function getActualDateRange(events: AuditTrailEvent[]): string {
  const dates = events.map(getAuditEventDate).filter((date): date is Date => Boolean(date));
  if (dates.length === 0) return 'Sin eventos';
  const timestamps = dates.map((date) => date.getTime());
  return `${dateLabel(new Date(Math.min(...timestamps)))} – ${dateLabel(new Date(Math.max(...timestamps)))}`;
}

function getEventSubject(event: AuditTrailEvent): string {
  if (event.subject) return event.subject;
  const { before, after } = getAuditSnapshots(event);
  const snapshot = after ?? before;
  const directName = snapshot && ['name', 'product_name', 'productName', 'description', 'client', 'customer_name', 'supplier_name']
    .map((key) => snapshot[key])
    .find((value) => typeof value === 'string' && value.trim());
  if (typeof directName === 'string') return directName;
  return event.entityId ? `ID ${event.entityId}` : 'Registro sin identificar';
}

function getEventTitle(event: AuditTrailEvent): string {
  const action = ACTION_LABELS[event.action] ?? event.action;
  const entity = ENTITY_LABELS[event.entityType] ?? event.entityType;
  return `${action} · ${entity} · ${getEventSubject(event)}`;
}

function getActorLabel(
  event: AuditTrailEvent,
  currentUser: { uid: string; displayName?: string } | null,
): string {
  if (event.actorName) return event.actorName;
  if (currentUser && event.actorUid === currentUser.uid) return currentUser.displayName?.trim() || 'Usuario actual';
  return event.actorUid ?? 'Usuario del sistema';
}

function getChangeDescription(event: AuditTrailEvent, currencySymbol?: string): string {
  if (event.detailState === 'missing') return 'Detalle del cambio no registrado';
  if (event.detailState === 'unchanged') return 'Sin cambios visibles';
  if (event.detailState === 'inserted') return 'Registro creado';
  if (event.detailState === 'deleted') return 'Registro eliminado';
  const descriptions = event.changes.slice(0, 2).map((change) =>
    `${formatAuditFieldLabel(change.field)} de ${formatAuditValue(change.before, change.field, currencySymbol)} a ${formatAuditValue(change.after, change.field, currencySymbol)}`,
  );
  if (event.changeCount > event.changes.length) descriptions.push(`+ ${event.changeCount - event.changes.length} campos`);
  return descriptions.join(' · ') || 'Sin cambios visibles';
}

function getSourceHref(event: AuditTrailEvent): string | null {
  if (!event.sourceId) return null;
  const id = encodeURIComponent(event.sourceId);
  if (event.sourceType === 'sales') return `/ventas?sale=${id}`;
  if (event.sourceType === 'products') return `/stock?producto=${id}&editar=${id}`;
  if (event.sourceType === 'cash_flow') return `/caja?movement=${id}`;
  if (event.sourceType === 'stock_intakes') return `/ingresos`;
  if (event.sourceType === 'cash_closing' || event.sourceType === 'cash_closings') return '/caja';
  return null;
}

function toWorkbookValue(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (Array.isArray(value) && value.length === 0) return 'Sin elementos';
  return JSON.stringify(value);
}

function getChangedFieldsText(event: AuditTrailEvent, currencySymbol?: string): string {
  const details = getAuditDetailRows(event);
  if (details.length === 0) return getChangeDescription(event, currencySymbol);
  return details.map((row) => `${row.label}: ${formatAuditValue(row.before, row.field, currencySymbol)} → ${formatAuditValue(row.after, row.field, currencySymbol)}`).join(' · ');
}

function getFilterSummary(filters: AuditTrailFilters, periodLabel: string, actorLabel?: string): string {
  const summary = [periodLabel];
  if (filters.entityType) summary.push(ENTITY_LABELS[filters.entityType] ?? filters.entityType);
  if (filters.action) summary.push(ACTION_LABELS[filters.action] ?? filters.action);
  if (filters.actorUid) summary.push(`Usuario: ${actorLabel ?? filters.actorUid}`);
  if (filters.search) summary.push(`Búsqueda: ${filters.search}`);
  return summary.join(' · ');
}

function groupByOperation(events: AuditTrailEvent[]): Array<{ id: string; events: AuditTrailEvent[] }> {
  const groups = new Map<string, AuditTrailEvent[]>();
  for (const event of events) {
    const transactionKey = event.createdAt
      ? `transaction:${event.actorUid ?? 'system'}:${event.createdAt}`
      : `event:${event.id}`;
    const key = event.operationId ? `operation:${event.operationId}` : transactionKey;
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([id, grouped]) => ({ id, events: grouped }));
}

export default function AuditTrail() {
  const { user, refetchToken } = useAuth();
  const [events, setEvents] = useState<AuditTrailEvent[]>([]);
  const [facets, setFacets] = useState<AuditEventFacet[]>([]);
  const [filteredDateRange, setFilteredDateRange] = useState<{ from: string | null; to: string | null }>({ from: null, to: null });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [period, setPeriod] = useState<PeriodPreset>('history');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [page, setPage] = useState(0);
  const [selectedEvent, setSelectedEvent] = useState<AuditTrailEvent | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('pdf');
  const [exportScope, setExportScope] = useState<ExportScope>('filtered');
  const [exportEvent, setExportEvent] = useState<AuditTrailEvent | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [historyCount, setHistoryCount] = useState<number | null>(null);
  const [historyDateRange, setHistoryDateRange] = useState<{ from: string | null; to: string | null }>({ from: null, to: null });
  const [historyCountLoading, setHistoryCountLoading] = useState(false);

  const periodBounds = useMemo(() => getPeriodBounds(period, customFrom, customTo), [period, customFrom, customTo]);
  const filters = useMemo<AuditTrailFilters>(() => ({
    search,
    entityType: entityFilter,
    action: actionFilter,
    actorUid: actorFilter,
    from: periodBounds.from,
    to: periodBounds.to,
  }), [search, entityFilter, actionFilter, actorFilter, periodBounds]);
  const selectedActorLabel = facets.find((facet) => facet.type === 'actor' && facet.value === actorFilter)?.label;
  const activeFilterSummary = useMemo(() => getFilterSummary(filters, periodBounds.label, selectedActorLabel), [filters, periodBounds.label, selectedActorLabel]);
  const groups = useMemo(() => groupByOperation(events), [events]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setPage(0);
      setSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [searchInput]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void getAuditEventFacets().then((result) => { if (!cancelled) setFacets(result); })
      .catch((error) => console.error('[AuditTrail] facet fetch error:', error));
    return () => { cancelled = true; };
  }, [user?.uid, refetchToken]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    if (periodBounds.invalid) {
      setEvents([]);
      setTotal(0);
      setLoading(false);
      return;
    }
    void searchAuditEvents(user.uid, filters, PAGE_SIZE, page * PAGE_SIZE)
      .then((result) => {
        if (cancelled) return;
        setEvents(result.events);
        setTotal(result.total);
        setFilteredDateRange(result.range);
        const lastPage = Math.max(0, Math.ceil(result.total / PAGE_SIZE) - 1);
        if (page > lastPage) setPage(lastPage);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'No se pudo cargar el historial.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user?.uid, refetchToken, filters, page, periodBounds.invalid]);

  useEffect(() => {
    if (!selectedEvent || !user || selectedEvent.metadata !== undefined) return;
    let cancelled = false;
    setDetailLoading(true);
    setDetailError('');
    void loadAuditEventDetails(user.uid, selectedEvent.id)
      .then((metadata) => {
        if (!cancelled) setSelectedEvent((current) => current?.id === selectedEvent.id ? { ...current, metadata } : current);
      })
      .catch((error) => {
        if (!cancelled) setDetailError(error instanceof Error ? error.message : 'No se pudo cargar el detalle del evento.');
      })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedEvent?.id, selectedEvent?.metadata, user?.uid]);

  useEffect(() => {
    if (!exportOpen || exportScope !== 'full' || !user || historyCount !== null) return;
    let cancelled = false;
    setHistoryCountLoading(true);
    void searchAuditEvents(user.uid, EMPTY_FILTERS, 1, 0)
      .then((result) => {
        if (cancelled) return;
        setHistoryCount(result.total);
        setHistoryDateRange(result.range);
      })
      .catch((error) => { if (!cancelled) setExportError(error instanceof Error ? error.message : 'No se pudo contar el historial.'); })
      .finally(() => { if (!cancelled) setHistoryCountLoading(false); });
    return () => { cancelled = true; };
  }, [exportOpen, exportScope, user?.uid, historyCount]);

  const openEvent = (event: AuditTrailEvent) => {
    setDetailError('');
    setSelectedEvent(event);
  };

  const openExport = () => {
    setExportEvent(null);
    setExportFormat('pdf');
    setExportScope('filtered');
    setExportError('');
    setExportOpen(true);
  };

  const openSelectedEventExport = () => {
    if (!selectedEvent) return;
    setExportEvent(selectedEvent);
    setSelectedEvent(null);
    setExportFormat('pdf');
    setExportScope('selected');
    setExportError('');
    setExportOpen(true);
  };

  const handleExport = async () => {
    if (!user || exporting || periodBounds.invalid) return;
    setExporting(true);
    setExportError('');
    const generatedAt = localDateInput(new Date()).replaceAll('-', '');
    const useSelectedEvent = exportFormat === 'pdf' && exportScope === 'selected' && exportEvent;
    try {
      const exportedEvents = useSelectedEvent
        ? [exportEvent]
        : await loadAllAuditEvents(user.uid, exportScope === 'full' ? EMPTY_FILTERS : filters);
      const exportedFilters = exportScope === 'full' ? EMPTY_FILTERS : filters;
      const exportPeriodLabel = exportScope === 'full' ? 'Historial completo' : periodBounds.label;
      const filterSummary = useSelectedEvent
        ? `Evento seleccionado · ${getEventTitle(exportEvent)}`
        : getFilterSummary(exportedFilters, exportPeriodLabel, selectedActorLabel);
      const rangeLabel = getActualDateRange(exportedEvents);

      if (exportFormat === 'pdf') {
        const rows = exportedEvents.map((event) => ({
          fecha: formatAuditEventTimestamp(event),
          accion: ACTION_LABELS[event.action] ?? event.action,
          entidad: ENTITY_LABELS[event.entityType] ?? event.entityType,
          registro: getEventSubject(event),
          usuario: getActorLabel(event, user),
          cambios: getChangedFieldsText(event, user.currencySymbol),
        }));
        await exportToPDF({
          businessName: user.businessName,
          currencySymbol: user.currencySymbol,
          rangeLabel,
        }, {
          title: 'Informe de trazabilidad',
          filtersLabel: filterSummary,
          orientation: 'landscape',
          columns: [
            { header: 'Fecha y hora', dataKey: 'fecha' },
            { header: 'Acción', dataKey: 'accion' },
            { header: 'Entidad', dataKey: 'entidad' },
            { header: 'Registro', dataKey: 'registro' },
            { header: 'Usuario', dataKey: 'usuario' },
            { header: 'Cambios · Antes → Después', dataKey: 'cambios' },
          ],
          rows,
          fileName: `trazabilidad-${generatedAt}.pdf`,
        });
      } else {
        const eventRows: Array<Array<string | number | Date | null>> = [
          ['ID del evento', 'Fecha y hora', 'Acción', 'Entidad', 'ID del registro', 'Registro afectado', 'Usuario', 'Cambios', 'ID de operación'],
          ...exportedEvents.map((event) => [
            event.id,
            new Date(event.createdAt),
            ACTION_LABELS[event.action] ?? event.action,
            ENTITY_LABELS[event.entityType] ?? event.entityType,
            event.entityId ?? '',
            getEventSubject(event),
            getActorLabel(event, user),
            getChangedFieldsText(event, user.currencySymbol),
            event.operationId ?? '',
          ]),
        ];
        const changeRows: Array<Array<string | number | Date | null>> = [
          ['ID del evento', 'Fecha y hora', 'Usuario', 'Entidad', 'Registro afectado', 'Campo modificado', 'Antes', 'Después'],
          ...exportedEvents.flatMap((event) => getAuditDetailRows(event).map((change) => [
            event.id,
            new Date(event.createdAt),
            getActorLabel(event, user),
            ENTITY_LABELS[event.entityType] ?? event.entityType,
            getEventSubject(event),
            change.label,
            toWorkbookValue(change.before),
            toWorkbookValue(change.after),
          ])),
        ];
        await exportWorkbookToExcel([
          { name: 'Eventos', rows: eventRows, widths: [38, 22, 18, 24, 38, 32, 28, 60, 36], dateTimeColumns: [1] },
          { name: 'Cambios', rows: changeRows, widths: [38, 22, 28, 24, 32, 28, 38, 38], dateTimeColumns: [1] },
        ], `trazabilidad-${generatedAt}.xlsx`, user.currencySymbol);
      }
      setExportOpen(false);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'No se pudo generar el archivo.');
    } finally {
      setExporting(false);
    }
  };

  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setEntityFilter('');
    setActionFilter('');
    setActorFilter('');
    setPeriod('history');
    setCustomFrom('');
    setCustomTo('');
    setPage(0);
  };

  const isFiltered = Boolean(searchInput.trim() || entityFilter || actionFilter || actorFilter || period !== 'history');
  const pageBounds = {
    page,
    pages: Math.ceil(total / PAGE_SIZE),
    start: total === 0 ? 0 : page * PAGE_SIZE,
    end: page * PAGE_SIZE + events.length,
    total,
    setPage,
  };
  const exportCount = exportScope === 'selected' ? 1 : exportScope === 'full' ? historyCount : total;

  const renderEvent = (event: AuditTrailEvent, nested = false) => {
    const href = getSourceHref(event);
    return (
      <div key={event.id} className={`flex items-start justify-between gap-4 p-4 sm:px-6 ${nested ? 'bg-slate-50/70 dark:bg-slate-950/20' : ''}`}>
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 rounded-xl bg-indigo-50 p-2 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-300"><History size={18} /></div>
          <div className="min-w-0 space-y-1">
            <p className="font-bold text-slate-900 dark:text-white">{getEventTitle(event)}</p>
            <p className="text-sm text-slate-700 dark:text-slate-300">{getChangeDescription(event, user?.currencySymbol)}</p>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">{getActorLabel(event, user)} · {formatAuditEventTimestamp(event)}</p>
            {href && <a href={href} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 dark:text-indigo-300 dark:hover:text-indigo-200">Ver {event.sourceType === 'sales' ? 'venta' : event.sourceType === 'cash_flow' ? 'movimiento en Caja' : ENTITY_LABELS[event.sourceType]?.toLowerCase() ?? 'origen'} <ArrowUpRight size={13} /></a>}
          </div>
        </div>
        <button type="button" onClick={() => openEvent(event)} className="shrink-0 rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-300" title="Ver detalle" aria-label={`Ver detalle: ${getEventTitle(event)}`}><Eye size={18} /></button>
      </div>
    );
  };

  return (
    <div className="business-page operational-page space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Trazabilidad</h2>
          <p className="text-slate-500 dark:text-slate-400">Historial de altas, cambios y eliminaciones operativas.</p>
        </div>
        <button type="button" onClick={openExport} disabled={loading || !user || searchInput.trim() !== search} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
          <Download size={16} /> Exportar
        </button>
      </div>

      <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900" aria-label="Filtros de trazabilidad">
        <div className="flex flex-col gap-3 lg:flex-row">
          <div className="relative min-w-56 flex-1">
            <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Buscar por acción, registro o usuario..." className="min-h-11 w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-4 outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-800 dark:bg-slate-950 dark:text-white" />
          </div>
          <label className="relative min-w-48">
            <span className="sr-only">Período</span>
            <History size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <select value={period} onChange={(event) => { setPeriod(event.target.value as PeriodPreset); setPage(0); }} className="min-h-11 w-full appearance-none rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-8 outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-800 dark:bg-slate-950 dark:text-white">
              <option value="history">Historial completo</option>
              <option value="today">Hoy</option>
              <option value="week">Esta semana</option>
              <option value="month">Este mes</option>
              <option value="custom">Personalizado</option>
            </select>
          </label>
        </div>

        {period === 'custom' && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs font-semibold text-slate-500">Desde<input type="date" value={customFrom} onChange={(event) => { setCustomFrom(event.target.value); setPage(0); }} className="min-h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-white" /></label>
            <label className="grid gap-1 text-xs font-semibold text-slate-500">Hasta<input type="date" value={customTo} onChange={(event) => { setCustomTo(event.target.value); setPage(0); }} className="min-h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-white" /></label>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-44 flex-1 sm:flex-none">
            <span className="sr-only">Entidad</span>
            <SlidersHorizontal size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <select value={entityFilter} onChange={(event) => { setEntityFilter(event.target.value); setPage(0); }} className="min-h-10 w-full appearance-none rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-8 text-sm outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-800 dark:bg-slate-950 dark:text-white">
              <option value="">Todas las entidades</option>
              {facets.filter((facet) => facet.type === 'entity').sort((a, b) => a.label.localeCompare(b.label, 'es')).map((facet) => <option key={facet.value} value={facet.value}>{ENTITY_LABELS[facet.value] ?? facet.label}</option>)}
            </select>
          </label>
          <label className="min-w-40 flex-1 sm:flex-none">
            <span className="sr-only">Acción</span>
            <select value={actionFilter} onChange={(event) => { setActionFilter(event.target.value); setPage(0); }} className="min-h-10 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-800 dark:bg-slate-950 dark:text-white">
              <option value="">Todas las acciones</option>
              {facets.filter((facet) => facet.type === 'action').sort((a, b) => a.label.localeCompare(b.label, 'es')).map((facet) => <option key={facet.value} value={facet.value}>{ACTION_LABELS[facet.value] ?? facet.label}</option>)}
            </select>
          </label>
          <label className="min-w-48 flex-1 sm:flex-none">
            <span className="sr-only">Usuario</span>
            <select value={actorFilter} onChange={(event) => { setActorFilter(event.target.value); setPage(0); }} className="min-h-10 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-800 dark:bg-slate-950 dark:text-white">
              <option value="">Todos los usuarios</option>
              {facets.filter((facet) => facet.type === 'actor').sort((a, b) => a.label.localeCompare(b.label, 'es')).map((facet) => <option key={facet.value} value={facet.value}>{facet.label}</option>)}
            </select>
          </label>
          {isFiltered && <button type="button" onClick={clearFilters} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><FilterX size={15} /> Limpiar filtros</button>}
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="font-semibold text-slate-800 dark:text-slate-200" aria-live="polite">{loading ? 'Buscando eventos…' : `${total.toLocaleString('es-AR')} ${total === 1 ? 'evento coincide' : 'eventos coinciden'}`}</p>
        <p className="text-slate-500 dark:text-slate-400">{periodBounds.label}{filters.entityType ? ` · ${ENTITY_LABELS[filters.entityType] ?? filters.entityType}` : ''}</p>
      </div>

      {periodBounds.invalid && <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">Revisá el rango de fechas: la fecha inicial no puede ser posterior a la fecha final.</p>}
      {loadError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200">{loadError}</p>}

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {loading ? <div className="p-10 text-center text-slate-500">Cargando página de eventos…</div> : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {groups.map((group) => group.events.length > 1 ? (
              <details key={group.id} className="group">
                <summary className="cursor-pointer list-none p-4 sm:px-6">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white">Operación agrupada · {group.events.length} cambios</p>
                      <p className="truncate text-xs text-slate-500 dark:text-slate-400">{getActorLabel(group.events[0], user)} · {formatAuditEventTimestamp(group.events[0])} · {group.events[0].operationId ? 'Operación identificada' : 'Misma transacción'}</p>
                    </div>
                    <span className="text-sm font-semibold text-indigo-600 group-open:rotate-180 dark:text-indigo-300">⌄</span>
                  </div>
                </summary>
                <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">{group.events.map((event) => renderEvent(event, true))}</div>
              </details>
            ) : renderEvent(group.events[0]))}
            {events.length === 0 && <div className="p-10 text-center text-slate-500">{total === 0 && !isFiltered ? 'Todavía no hay eventos de trazabilidad.' : 'No hay eventos que coincidan con estos filtros.'}</div>}
          </div>
        )}
      </div>

      <Pagination {...pageBounds} />

      <Modal isOpen={selectedEvent !== null} onClose={() => setSelectedEvent(null)} title="Detalle del evento">
        {selectedEvent && (
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/60">
              <p className="font-bold text-slate-900 dark:text-white">{getEventTitle(selectedEvent)}</p>
              <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-slate-500 dark:text-slate-400">Entidad</dt><dd className="font-medium text-slate-800 dark:text-slate-200">{ENTITY_LABELS[selectedEvent.entityType] ?? selectedEvent.entityType}</dd></div>
                <div><dt className="text-slate-500 dark:text-slate-400">ID del registro</dt><dd className="break-all font-mono text-xs text-slate-800 dark:text-slate-200">{selectedEvent.entityId ?? '—'}</dd></div>
                <div><dt className="text-slate-500 dark:text-slate-400">Usuario</dt><dd className="break-all text-xs text-slate-800 dark:text-slate-200">{getActorLabel(selectedEvent, user)}</dd></div>
                <div><dt className="text-slate-500 dark:text-slate-400">Fecha</dt><dd className="text-slate-800 dark:text-slate-200">{formatAuditEventTimestamp(selectedEvent)}</dd></div>
              </dl>
              {getSourceHref(selectedEvent) && <a href={getSourceHref(selectedEvent) ?? undefined} className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-indigo-600 hover:text-indigo-800 dark:text-indigo-300">Abrir operación de origen <ArrowUpRight size={15} /></a>}
            </div>
            <div>
              <div className="mb-2 flex items-baseline justify-between gap-3">
                <p className="text-sm font-bold text-slate-700 dark:text-slate-300">{selectedEvent.action === 'update' ? 'Cambios realizados' : selectedEvent.action === 'delete' ? 'Datos antes de eliminar' : 'Datos registrados'}</p>
                {selectedEvent.action === 'update' && selectedEvent.changeCount > 0 && <span className="text-xs text-slate-500">{selectedEvent.changeCount} {selectedEvent.changeCount === 1 ? 'campo modificado' : 'campos modificados'}</span>}
              </div>
              {detailLoading ? <p className="rounded-xl border border-slate-200 p-4 text-sm text-slate-500 dark:border-slate-700">Cargando Antes y Después…</p> : detailError ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200">{detailError}</p> : (() => {
                const rows = getAuditDetailRows(selectedEvent);
                const { before, after } = getAuditSnapshots(selectedEvent);
                if (rows.length === 0) {
                  const noDetailsMessage = selectedEvent.detailState === 'unchanged'
                    ? 'Sin cambios visibles'
                    : !before && !after
                      ? 'Detalle del cambio no registrado'
                      : 'No hay campos visibles para este evento.';
                  return <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">{noDetailsMessage}</p>;
                }
                const isUpdate = selectedEvent.action === 'update';
                return (
                  <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
                    {rows.map((row) => (
                      <div key={row.field} className={`grid gap-2 border-b border-slate-100 p-3 last:border-b-0 dark:border-slate-800 ${isUpdate ? 'sm:grid-cols-[minmax(8rem,0.7fr)_1fr_1fr]' : 'sm:grid-cols-[minmax(10rem,0.7fr)_1.5fr]'}`}>
                        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{row.label}</p>
                        {isUpdate && <div><p className="text-xs text-slate-500">Antes</p><p className="whitespace-pre-line break-words text-sm text-slate-600 dark:text-slate-400">{formatAuditValue(row.before, row.field, user?.currencySymbol)}</p></div>}
                        <div><p className="text-xs text-slate-500">{isUpdate ? 'Después' : 'Valor'}</p><p className="whitespace-pre-line break-words text-sm font-medium text-slate-900 dark:text-white">{formatAuditValue(selectedEvent.action === 'delete' ? row.before : row.after, row.field, user?.currencySymbol)}</p></div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
            <div className="flex justify-end border-t border-slate-200 pt-4 dark:border-slate-700">
              <button type="button" onClick={openSelectedEventExport} disabled={detailLoading || selectedEvent.metadata === undefined} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"><Download size={15} /> Exportar evento PDF</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal isOpen={exportOpen} onClose={() => { if (!exporting) setExportOpen(false); }} title="Exportar trazabilidad">
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { setExportFormat('pdf'); setExportError(''); }} className={`min-h-10 rounded-lg px-4 text-sm font-semibold ${exportFormat === 'pdf' ? 'bg-indigo-600 text-white' : 'border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`}>PDF</button>
            <button type="button" onClick={() => { setExportFormat('excel'); if (exportScope === 'selected') setExportScope('filtered'); setExportError(''); }} className={`min-h-10 rounded-lg px-4 text-sm font-semibold ${exportFormat === 'excel' ? 'bg-indigo-600 text-white' : 'border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`}><FileSpreadsheet size={15} className="mr-1.5 inline" />Excel</button>
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-200">Qué incluir</legend>
            {exportFormat === 'pdf' && exportEvent && <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700"><input type="radio" name="audit-export-scope" checked={exportScope === 'selected'} onChange={() => setExportScope('selected')} className="mt-1 accent-indigo-600" /><span><span className="block text-sm font-semibold">Evento seleccionado</span><span className="text-xs text-slate-500">{getEventTitle(exportEvent)}</span></span></label>}
            {exportFormat === 'pdf' && <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700"><input type="radio" name="audit-export-scope" checked={exportScope === 'filtered'} onChange={() => setExportScope('filtered')} className="mt-1 accent-indigo-600" /><span><span className="block text-sm font-semibold">Resultados filtrados</span><span className="text-xs text-slate-500">La búsqueda y los filtros actuales</span></span></label>}
            {exportFormat === 'excel' && <>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700"><input type="radio" name="audit-export-scope" checked={exportScope === 'filtered'} onChange={() => setExportScope('filtered')} className="mt-1 accent-indigo-600" /><span><span className="block text-sm font-semibold">Resultados filtrados</span><span className="text-xs text-slate-500">La misma selección visible en pantalla</span></span></label>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700"><input type="radio" name="audit-export-scope" checked={exportScope === 'full'} onChange={() => { setHistoryCount(null); setHistoryDateRange({ from: null, to: null }); setExportScope('full'); }} className="mt-1 accent-indigo-600" /><span><span className="block text-sm font-semibold">Historial completo</span><span className="text-xs text-slate-500">Todos los eventos, sin filtros</span></span></label>
            </>}
          </fieldset>

          <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm dark:border-indigo-900/70 dark:bg-indigo-950/30">
            <p className="font-bold text-indigo-950 dark:text-indigo-100">Vista previa de la exportación</p>
            <dl className="mt-2 grid gap-2 sm:grid-cols-[auto_1fr]">
              <dt className="text-indigo-800/70 dark:text-indigo-200/70">Período real</dt><dd className="font-medium text-indigo-950 dark:text-indigo-100">{exportScope === 'full' ? formatActualDateRange(historyDateRange) : exportScope === 'selected' && exportEvent ? getActualDateRange([exportEvent]) : formatActualDateRange(filteredDateRange)}</dd>
              <dt className="text-indigo-800/70 dark:text-indigo-200/70">Filtros</dt><dd className="break-words font-medium text-indigo-950 dark:text-indigo-100">{exportScope === 'selected' && exportEvent ? `Evento seleccionado · ${getEventTitle(exportEvent)}` : exportScope === 'full' ? 'Historial completo · sin filtros' : activeFilterSummary}</dd>
              <dt className="text-indigo-800/70 dark:text-indigo-200/70">Eventos incluidos</dt><dd className="font-medium text-indigo-950 dark:text-indigo-100">{historyCountLoading ? 'Contando…' : (exportCount ?? 0).toLocaleString('es-AR')}</dd>
            </dl>
            {exportFormat === 'excel' && <p className="mt-2 text-xs text-indigo-800/70 dark:text-indigo-200/70">El archivo tendrá las hojas Eventos y Cambios; las fechas quedan ordenables y los encabezados fijos.</p>}
          </div>

          {exportError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-200">{exportError}</p>}
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4 dark:border-slate-700">
            <button type="button" onClick={() => setExportOpen(false)} disabled={exporting} className="min-h-10 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300">Cancelar</button>
            <button type="button" onClick={() => void handleExport()} disabled={exporting || historyCountLoading || periodBounds.invalid || (exportScope === 'full' && historyCount === null)} className="min-h-10 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-50">{exporting ? 'Generando…' : `Generar ${exportFormat === 'pdf' ? 'PDF' : 'Excel'}`}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
