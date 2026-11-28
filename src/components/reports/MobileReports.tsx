import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, FileDown, FileSpreadsheet, MoreHorizontal } from 'lucide-react';
import { formatCurrency, formatDate, roundPrice } from '../../lib/utils';
import type { ReportFilterOption, ReportFilters, ReportRangePreset, ReportSelectionFilters, ReportTopProduct, SalesReportData } from '../../types';

interface MobileReportsProps {
  filters: ReportFilters;
  report: SalesReportData | null;
  previousReport: SalesReportData | null;
  previousRangeLabel: string;
  selection: ReportSelectionFilters;
  categoryOptions: ReportFilterOption[];
  holderOptions: ReportFilterOption[];
  onSelectionChange: (field: keyof ReportSelectionFilters, value: string) => void;
  onClearSelection: () => void;
  loading: boolean;
  error: string | null;
  exporting: 'excel' | 'pdf' | null;
  onPresetChange: (preset: ReportRangePreset) => void;
  onCustomDate: (field: 'from' | 'to', value: string) => void;
  onExportExcel: () => void;
  onExportPDF: (mode?: 'summary' | 'detail') => void;
}

const periods: { id: ReportRangePreset; label: string }[] = [
  { id: 'today', label: 'Hoy' },
  { id: '7d', label: '7 días' },
  { id: 'thisMonth', label: 'Este mes' },
  { id: 'custom', label: 'Elegir fechas' },
];

const paymentColors = [
  'bg-gradient-to-r from-indigo-700 via-indigo-500 to-violet-300 shadow-[0_0_14px_rgba(99,102,241,0.38)]',
  'bg-gradient-to-r from-emerald-700 via-emerald-500 to-teal-300 shadow-[0_0_14px_rgba(16,185,129,0.34)]',
  'bg-gradient-to-r from-amber-700 via-amber-500 to-yellow-300 shadow-[0_0_14px_rgba(245,158,11,0.32)]',
  'bg-gradient-to-r from-sky-700 via-sky-500 to-cyan-300 shadow-[0_0_14px_rgba(56,189,248,0.32)]',
  'bg-gradient-to-r from-pink-700 via-pink-500 to-rose-300 shadow-[0_0_14px_rgba(236,72,153,0.32)]',
];

export default function MobileReports({
  filters, report, previousReport, previousRangeLabel, selection, categoryOptions, holderOptions,
  onSelectionChange, onClearSelection, loading, error, exporting, onPresetChange, onCustomDate,
  onExportExcel, onExportPDF,
}: MobileReportsProps) {
  const [visibleSales, setVisibleSales] = useState(5);
  const [showExports, setShowExports] = useState(false);
  const [productMetric, setProductMetric] = useState<'quantity' | 'revenue' | 'profit'>('quantity');
  const [selectedProduct, setSelectedProduct] = useState<ReportTopProduct | null>(null);
  useEffect(() => {
    setVisibleSales(5);
    setSelectedProduct(null);
  }, [filters.from, filters.to, selection.categoryId, selection.holderId, selection.status]);

  const daily = useMemo(() => report?.daily.slice(-7) ?? [], [report]);
  const maxDaily = Math.max(1, ...daily.map(day => day.total));
  const rankedProducts = useMemo(() => [...(report?.topProducts ?? [])].sort((a, b) => {
    const value = (item: typeof a) => productMetric === 'quantity' ? item.quantity : productMetric === 'revenue' ? item.revenue : item.grossProfit ?? Number.NEGATIVE_INFINITY;
    return value(b) - value(a);
  }), [report, productMetric]);
  const selectedProductTickets = useMemo(() => {
    if (!report || !selectedProduct) return [];
    const matches = report.products.filter(product => selectedProduct.productId
      ? product.productId === selectedProduct.productId
      : product.productName === selectedProduct.productName);
    const tickets = new Map<string, {
      saleId: string; ticketNumber: string; date: string; client: string | null;
      ticketTotal: number; quantity: number; revenue: number; grossProfit: number | null;
    }>();
    for (const product of matches) {
      const sale = report.sales.find(row => row.id === product.saleId);
      if (!sale) continue;
      const ticket = tickets.get(product.saleId) ?? {
        saleId: sale.id, ticketNumber: sale.ticketNumber, date: sale.date, client: sale.client,
        ticketTotal: sale.total, quantity: 0, revenue: 0, grossProfit: 0,
      };
      ticket.quantity += product.quantity;
      ticket.revenue += product.total;
      ticket.grossProfit = ticket.grossProfit === null || product.grossProfit === null
        ? null
        : ticket.grossProfit + product.grossProfit;
      tickets.set(product.saleId, ticket);
    }
    return [...tickets.values()].sort((a, b) => b.date.localeCompare(a.date));
  }, [report, selectedProduct]);

  const productValue = (product: typeof rankedProducts[number]) => productMetric === 'quantity' ? product.quantity : productMetric === 'revenue' ? product.revenue : product.grossProfit ?? 0;
  const maxProduct = Math.max(1, ...rankedProducts.map(productValue));
  const maxPayment = Math.max(1, ...(report?.byPayment.map(item => item.total) ?? []));
  const comparisonMetrics: Array<{ label: string; current: number | null; previous: number | null }> = report && previousReport ? [
    { label: 'Vendido', current: report.kpis.totalSales, previous: previousReport.kpis.totalSales },
    { label: 'Cobrado', current: report.kpis.collectedAmount, previous: previousReport.kpis.collectedAmount },
    { label: 'Ganancia bruta', current: report.kpis.costAvailableCount ? report.kpis.grossProfit : null, previous: previousReport.kpis.costAvailableCount ? previousReport.kpis.grossProfit : null },
    { label: 'Resultado', current: report.kpis.costAvailableCount ? report.kpis.netProfit : null, previous: previousReport.kpis.costAvailableCount ? previousReport.kpis.netProfit : null },
  ] : [];

  return (
    <main data-testid="mobile-reports" className="business-page mx-auto flex w-full max-w-xl flex-col gap-4 px-4 pb-8 pt-3 text-slate-900 dark:text-white">
      <header className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight">Reportes</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Cómo vienen tus ventas</p>
        </div>
        <div className="relative">
          <button type="button" aria-label="Más opciones: exportar el reporte" aria-expanded={showExports} onClick={() => setShowExports(value => !value)} className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <MoreHorizontal size={20} />
          </button>
          {showExports && <div role="menu" className="absolute right-0 top-12 z-20 flex min-w-44 flex-col rounded-xl border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <button role="menuitem" type="button" disabled={!report || exporting !== null} onClick={() => { setShowExports(false); onExportExcel(); }} className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-sm disabled:opacity-50"><FileSpreadsheet size={17} /> Exportar Excel</button>
            <button role="menuitem" type="button" disabled={!report || exporting !== null} onClick={() => { setShowExports(false); onExportPDF('summary'); }} className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-sm disabled:opacity-50"><FileDown size={17} /> PDF resumen</button>
            <button role="menuitem" type="button" disabled={!report || exporting !== null} onClick={() => { setShowExports(false); onExportPDF('detail'); }} className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-sm disabled:opacity-50"><FileDown size={17} /> PDF detallado</button>
          </div>}
        </div>
      </header>

      <section aria-label="Período del reporte" className="flex gap-2 overflow-x-auto pb-1">
        {periods.map(period => <button key={period.id} type="button" aria-pressed={filters.preset === period.id} onClick={() => onPresetChange(period.id)} className={`min-h-11 shrink-0 rounded-full border px-4 text-sm font-semibold ${filters.preset === period.id ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'}`}>
          {period.label}
        </button>)}
      </section>

      {filters.preset === 'custom' && <section aria-label="Elegir fechas" className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Desde<input aria-label="Desde" type="date" value={filters.from} max={filters.to} onChange={event => onCustomDate('from', event.target.value)} className="min-h-11 rounded-lg border border-slate-200 bg-slate-50 px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Hasta<input aria-label="Hasta" type="date" value={filters.to} max={new Date().toISOString().slice(0, 10)} min={filters.from} onChange={event => onCustomDate('to', event.target.value)} className="min-h-11 rounded-lg border border-slate-200 bg-slate-50 px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></label>
      </section>}

      {report && (
        <section aria-label="Filtros del reporte" className="grid grid-cols-1 gap-2 rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Categoría
            <select value={selection.categoryId} onChange={event => onSelectionChange('categoryId', event.target.value)} className="min-h-11 rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              <option value="all">Todas las categorías</option>{categoryOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Titular
            <select value={selection.holderId} onChange={event => onSelectionChange('holderId', event.target.value)} className="min-h-11 rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              <option value="all">Todos los titulares</option>{holderOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Estado de cobro
            <select value={selection.status} onChange={event => onSelectionChange('status', event.target.value as ReportSelectionFilters['status'])} className="min-h-11 rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              <option value="all">Todos los estados</option><option value="Pagado">Pagado</option><option value="Pendiente">Pendiente</option><option value="No Pagado">No pagado</option>
            </select>
          </label>
          <button type="button" onClick={onClearSelection} disabled={selection.categoryId === 'all' && selection.holderId === 'all' && selection.status === 'all'} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200">Limpiar filtros</button>
          <p className="text-xs text-slate-500 dark:text-slate-400">Categoría y titular seleccionan tickets completos con algún producto coincidente; estado filtra tickets. Cobros y gastos siguen la fecha real del movimiento.</p>
        </section>
      )}

      {error && <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">No se pudo generar el reporte. {error}</div>}
      {loading && !report && <div role="status" className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Cargando reporte…</div>}
      {report && <>
        <section aria-label="Resumen de ventas" className="grid grid-cols-2 gap-2.5">
          <Metric label="Vendido" value={formatCurrency(roundPrice(report.kpis.totalSales))} hint={`${report.kpis.transactionCount} tickets · ${report.kpis.unitsSold} unidades`} />
          <Metric label="Cobrado en el período" value={formatCurrency(roundPrice(report.kpis.collectedAmount))} hint="Por fecha de pago" />
          <Metric label="Por cobrar" value={formatCurrency(roundPrice(report.kpis.pendingAmount))} hint="Saldo actual de estas ventas" warning />
          <Metric label="Costo de lo vendido" value={report.kpis.costAvailableCount ? formatCurrency(roundPrice(report.kpis.costOfGoodsSold)) : 'Sin datos'} hint={`${report.kpis.costAvailableCount}/${report.kpis.transactionCount} tickets completos`} />
          <Metric label="Ganancia bruta" value={report.kpis.costAvailableCount ? formatCurrency(roundPrice(report.kpis.grossProfit)) : 'Sin datos'} hint={`${report.kpis.costMissingCount} sin costo histórico`} />
          <Metric label="Resultado tras gastos" value={report.kpis.costAvailableCount ? formatCurrency(roundPrice(report.kpis.netProfit)) : 'Sin datos'} hint={`Gastos: ${formatCurrency(roundPrice(report.kpis.expenseTotal))}${report.kpis.costMissingCount ? ` · parcial: ${report.kpis.costMissingCount} costos faltantes` : ''}`} />
          <Metric label="Envíos cobrados" value={formatCurrency(roundPrice(report.shippingCollected))} hint="Estimado por los cobros registrados" />
        </section>

        {previousReport && (
          <section aria-label="Comparación con el período anterior" className="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
            <h2 className="text-sm font-bold">Comparado con {previousRangeLabel}</h2>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {comparisonMetrics.map(({ label, current, previous }) => {
                const change = current === null || previous === null
                  ? 'Sin datos de costo'
                  : previous === 0
                    ? (current === 0 ? '0%' : 'Nuevo')
                    : ((current - previous) / Math.abs(previous) * 100).toFixed(1) + '%';
                return <div key={label} className="rounded-lg bg-white p-2 dark:bg-slate-900">
                  <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
                  <strong className="block text-sm">{current === null ? 'Sin datos' : formatCurrency(roundPrice(current))}</strong>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">Anterior {previous === null ? 'Sin datos' : formatCurrency(roundPrice(previous))} · {change}</span>
                </div>;
              })}
            </div>
          </section>
        )}

        <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-indigo-50 p-4 shadow-[0_12px_32px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 dark:shadow-[0_18px_42px_rgba(0,0,0,0.32)]">
          <div className="mb-4 flex items-baseline justify-between gap-2"><h2 className="text-base font-bold">Cobros por fecha de pago</h2><span className="text-xs text-slate-500 dark:text-slate-400">Últimos {daily.length} días</span></div>
          {daily.length === 0 ? <p className="py-5 text-center text-sm text-slate-500 dark:text-slate-400">Sin datos para graficar</p> : <div role="img" aria-label="Gráfico de barras de cobros por fecha de pago" className="relative flex h-40 items-end gap-1.5 border-b border-slate-300/70 pb-1 dark:border-slate-700" style={{ backgroundImage: 'repeating-linear-gradient(to top, rgba(148,163,184,0.12) 0 1px, transparent 1px 25%)' }}>
            {daily.map(point => <div key={point.date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2" title={`${formatDate(point.date)}: ${formatCurrency(point.total)}`}>
              <span className="w-full max-w-8 rounded-t-lg bg-gradient-to-t from-indigo-800 via-indigo-500 to-violet-300 shadow-[0_0_18px_rgba(99,102,241,0.28)] transition-all duration-300" style={{ height: `${Math.max(4, point.total / maxDaily * 100)}%` }} />
              <span className="text-[10px] text-slate-500 dark:text-slate-400">{formatDate(point.date).split(' ')[0]?.slice(0, 2)}</span>
            </div>)}
          </div>}
        </section>

        <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-violet-50 shadow-[0_12px_32px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 dark:shadow-[0_18px_42px_rgba(0,0,0,0.32)]">
          <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
            <h2 className="text-sm font-bold">Productos</h2>
            <select aria-label="Ordenar productos" value={productMetric} onChange={event => setProductMetric(event.target.value as typeof productMetric)} className="min-h-9 max-w-44 rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-800">
              <option value="quantity">Unidades vendidas</option><option value="revenue">Importe vendido</option><option value="profit">Ganancia bruta</option>
            </select>
          </div>
          {rankedProducts.length === 0 ? <p className="px-4 py-5 text-sm text-slate-500 dark:text-slate-400">Sin ventas en el período</p> : rankedProducts.slice(0, 5).map((product, index) => <button type="button" key={`${product.productId || product.productName}-${index}`} aria-label={`Ver tickets de ${product.productName}`} onClick={() => setSelectedProduct(product)} className="group block w-full border-t border-slate-100 px-4 py-3 text-left first:border-0 transition-colors hover:bg-indigo-50/60 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500 dark:border-slate-800 dark:hover:bg-indigo-500/5">
            <div className="mb-2 flex items-center gap-2"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-700 text-[10px] font-black text-white shadow-[0_4px_12px_rgba(99,102,241,0.35)]">{index + 1}</span><span className="min-w-0 flex-1 truncate text-sm font-semibold">{product.productName}</span><span className="text-sm font-bold">{productMetric === 'quantity' ? `${product.quantity} u.` : productMetric === 'revenue' ? formatCurrency(roundPrice(product.revenue)) : product.grossProfit === null ? 'Sin costo' : formatCurrency(roundPrice(product.grossProfit))}</span></div>
            <div className="ml-8 flex items-center gap-2"><div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 shadow-inner dark:bg-slate-950/80"><div className="h-full rounded-full bg-gradient-to-r from-indigo-600 via-violet-500 to-fuchsia-300 shadow-[0_0_12px_rgba(139,92,246,0.42)] transition-all duration-500" style={{ width: `${Math.max(3, productValue(product) / maxProduct * 100)}%` }} /></div><span className="text-xs text-slate-500 dark:text-slate-400">{product.quantity} u. · {formatCurrency(roundPrice(product.revenue))}</span></div>
          </button>)}
          {selectedProduct && <div className="border-t border-slate-200 p-4 dark:border-slate-800">
            <div className="mb-3 flex items-center justify-between gap-2"><div><h3 className="text-sm font-bold">Tickets · {selectedProduct.productName}</h3><p className="text-xs text-slate-500 dark:text-slate-400">{selectedProductTickets.length} tickets</p></div><button type="button" onClick={() => setSelectedProduct(null)} className="min-h-9 rounded-lg border border-slate-200 px-3 text-xs font-semibold dark:border-slate-700">Cerrar</button></div>
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {selectedProductTickets.map(ticket => <a key={ticket.saleId} href={`/ventas?sale=${encodeURIComponent(ticket.saleId)}`} className="block rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                <div className="flex items-center justify-between gap-2"><strong className="text-xs text-indigo-600 dark:text-indigo-300">{ticket.ticketNumber} · {formatDate(ticket.date)}</strong><strong className="text-xs">{ticket.grossProfit === null ? 'Sin costo' : formatCurrency(roundPrice(ticket.grossProfit))}</strong></div>
                <p className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400">{ticket.client || 'Sin cliente'} · {ticket.quantity} u. · Producto {formatCurrency(roundPrice(ticket.revenue))} · Ticket {formatCurrency(roundPrice(ticket.ticketTotal))}</p>
              </a>)}
            </div>
          </div>}
        </section>

        <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-emerald-50 p-1 shadow-[0_12px_32px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 dark:shadow-[0_18px_42px_rgba(0,0,0,0.32)]">
          <h2 className="px-3 pb-2 pt-3 text-sm font-bold">Cobros por medio de pago</h2>
          {report.byPayment.filter(item => item.total > 0).length === 0 ? <p className="px-4 py-5 text-sm text-slate-500 dark:text-slate-400">Sin ventas cobradas en el período</p> : report.byPayment.filter(item => item.total > 0).map((payment, index) => <div key={payment.paymentMethod} className="mx-2 mb-2 rounded-xl border border-slate-200/70 bg-white/65 px-3 py-3 dark:border-slate-700/70 dark:bg-slate-950/30">
            <div className="mb-2 flex justify-between gap-2 text-sm"><span>{payment.paymentMethod}</span><strong>{formatCurrency(roundPrice(payment.total))} <span className="font-normal text-slate-500">· {Math.round(payment.total / Math.max(1, report.kpis.collectedAmount) * 100)}%</span></strong></div>
            <div className="h-2.5 overflow-hidden rounded-full bg-slate-100 shadow-inner dark:bg-slate-950/80"><div className={`h-full rounded-full ${paymentColors[index % paymentColors.length]}`} style={{ width: `${Math.min(100, payment.total / maxPayment * 100)}%` }} /></div>
          </div>)}
        </section>

        <section aria-label="Detalle de ventas" className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between px-1"><h2 className="text-sm font-bold">Detalle de ventas</h2><span className="text-xs text-slate-500 dark:text-slate-400">{report.sales.length} en el período</span></div>
          {report.sales.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-5 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">No hay ventas en el período seleccionado</p> : report.sales.slice(0, visibleSales).map(sale => <article key={sale.id} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3"><div className="min-w-0"><a href={`/ventas?sale=${encodeURIComponent(sale.id)}`} className="text-xs font-bold text-indigo-600 dark:text-indigo-300">{sale.ticketNumber}</a><p className="mt-1 text-sm font-semibold">{sale.productName}</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{sale.client} · {formatDate(sale.date)} · {sale.quantity} u.</p></div><strong className="shrink-0 text-sm">{formatCurrency(roundPrice(sale.total))}</strong></div>
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400"><span>Subtotal: {formatCurrency(roundPrice(sale.subtotal))}</span><span>Descuento: {formatCurrency(roundPrice(sale.discount))}</span><span>Ajuste: {formatCurrency(roundPrice(sale.adjustment))}</span><span>Envío: {formatCurrency(roundPrice(sale.shipping))}</span><span>Cobrado: {formatCurrency(roundPrice(sale.collected))}</span><span>Saldo: {formatCurrency(roundPrice(sale.pending))}</span></div>
            <div className="mt-3 flex items-center justify-between gap-2"><span className="text-xs text-slate-500 dark:text-slate-400">{sale.paymentMethod}</span><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${sale.status === 'Pagado' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>{sale.status}</span></div>
          </article>)}
          {report.sales.length > visibleSales && <button type="button" onClick={() => setVisibleSales(report.sales.length)} className="min-h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-indigo-300">Ver todas las ventas del período <ChevronDown className="ml-1 inline" size={16} /></button>}
        </section>
      </>}
      {!report && !loading && !error && <div className="flex items-center gap-2 rounded-xl bg-slate-100 p-4 text-sm text-slate-600 dark:bg-slate-900 dark:text-slate-300"><CalendarDays size={18} />Elegí un período para ver tus ventas.</div>}
    </main>
  );
}

function Metric({ label, value, hint, warning = false }: { label: string; value: string; hint?: string; warning?: boolean }) {
  return <div className="flex min-h-24 flex-col justify-center gap-1 rounded-2xl border border-slate-200 bg-white px-3.5 py-3 dark:border-slate-800 dark:bg-slate-900">
    <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span><strong className={`truncate text-lg font-bold ${warning ? 'text-amber-700 dark:text-amber-300' : ''}`}>{value}</strong>{hint && <span className="text-xs text-slate-500 dark:text-slate-400">{hint}</span>}
  </div>;
}
