import { usePagination } from '../hooks/usePagination';
import Pagination from '../components/Pagination';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../AuthContext';
import { usePermission } from '../hooks/usePermission';
import { db } from '../lib/db';
import { showToast } from '../lib/toast';
import { formatCurrency, formatDate, roundPrice, todayString, cn } from '../lib/utils';
import {
  exportSalesReportToExcel,
  exportSalesReportToPDF,
} from '../lib/exportUtils';
import type {
  CatalogConfig,
  ReportFilters,
  ReportRangePreset,
  SalesReportData,
  ReportTopProduct,
  ReportSelectionFilters,
} from '../types';
import {
  TrendingUp,
  Receipt,
  Award,
  Calendar,
  ChevronDown,
  FileSpreadsheet,
  FileDown,
  Loader2,
  AlertCircle,
  Wallet,
  Clock,
  Truck,
  BarChart3,
} from 'lucide-react';
import { motion } from 'motion/react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  PieChart,
  Pie,
  Cell,
  Legend,
} from 'recharts';
import '../styles/business-redesign.css';
import { useIsMobile } from '../hooks/useIsMobile';
import MobileReports from '../components/reports/MobileReports';

const PRESETS: { id: ReportRangePreset; label: string }[] = [
  { id: 'today',     label: 'Hoy' },
  { id: '7d',        label: 'Últimos 7 días' },
  { id: '30d',       label: 'Últimos 30 días' },
  { id: 'thisMonth', label: 'Este mes' },
  { id: 'lastMonth', label: 'Mes anterior' },
  { id: 'custom',    label: 'Personalizado' },
];

const PIE_COLORS = ['#6366f1', '#10b981', '#f59e0b', '#3b82f6', '#ec4899', '#8b5cf6', '#14b8a6'];
const PIE_DEPTH_COLORS = ['#3730a3', '#047857', '#b45309', '#1d4ed8', '#be185d', '#6d28d9', '#0f766e'];

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function resolvePresetRange(preset: ReportRangePreset): { from: string; to: string } {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (preset) {
    case 'today': {
      return { from: ymd(today), to: ymd(today) };
    }
    case '7d': {
      const from = new Date(today);
      from.setDate(from.getDate() - 6);
      return { from: ymd(from), to: ymd(today) };
    }
    case '30d': {
      const from = new Date(today);
      from.setDate(from.getDate() - 29);
      return { from: ymd(from), to: ymd(today) };
    }
    case 'thisMonth': {
      const from = new Date(today.getFullYear(), today.getMonth(), 1);
      return { from: ymd(from), to: ymd(today) };
    }
    case 'lastMonth': {
      const from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const to   = new Date(today.getFullYear(), today.getMonth(), 0);
      return { from: ymd(from), to: ymd(to) };
    }
    case 'custom':
    default:
      return { from: ymd(today), to: ymd(today) };
  }
}

function rangeLabel(from: string, to: string): string {
  if (from === to) return formatDate(from);
  return `${formatDate(from)} – ${formatDate(to)}`;
}

function shiftDate(value: string, offsetDays: number): string {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
}

function previousRange(from: string, to: string): { from: string; to: string } {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);
  const startMs = Date.UTC(fromYear, fromMonth - 1, fromDay);
  const endMs = Date.UTC(toYear, toMonth - 1, toDay);
  const days = Math.floor((endMs - startMs) / 86_400_000) + 1;
  const previousTo = shiftDate(from, -1);
  return { from: shiftDate(previousTo, -(days - 1)), to: previousTo };
}

function selectReportData(data: SalesReportData, selection: ReportSelectionFilters): SalesReportData {
  const hasProductFilter = selection.categoryId !== 'all' || selection.holderId !== 'all';
  const matchingSaleIds = new Set(data.products.filter(product =>
    (selection.categoryId === 'all' || product.categoryId === selection.categoryId)
    && (selection.holderId === 'all' || product.holders.some(holder => holder.id === selection.holderId)),
  ).map(product => product.saleId));
  const sales = data.sales.filter(sale =>
    (selection.status === 'all' || sale.status === selection.status)
    && (!hasProductFilter || matchingSaleIds.has(sale.id)),
  );
  const saleIds = new Set(sales.map(sale => sale.id));
  const products = data.products.filter(product => saleIds.has(product.saleId));
  const productsBySale = new Map<string, typeof products>();
  for (const product of products) {
    const rows = productsBySale.get(product.saleId) ?? [];
    rows.push(product);
    productsBySale.set(product.saleId, rows);
  }
  const completeSaleIds = new Set(sales.filter(sale => {
    const rows = productsBySale.get(sale.id) ?? [];
    return rows.length > 0 && rows.every(row => row.costAvailable && row.cost !== null);
  }).map(sale => sale.id));
  const groupedProducts = new Map<string, {
    productId: string; productName: string; quantity: number; revenue: number;
    grossProfit: number; costAvailableCount: number; costMissingCount: number;
  }>();
  for (const product of products) {
    const key = product.productId ?? product.productName;
    const grouped = groupedProducts.get(key) ?? {
      productId: product.productId ?? '', productName: product.productName, quantity: 0, revenue: 0,
      grossProfit: 0, costAvailableCount: 0, costMissingCount: 0,
    };
    grouped.quantity += product.quantity;
    grouped.revenue += product.total;
    if (product.costAvailable && product.grossProfit !== null) {
      grouped.grossProfit += product.grossProfit;
      grouped.costAvailableCount += 1;
    } else grouped.costMissingCount += 1;
    groupedProducts.set(key, grouped);
  }
  const topProducts: ReportTopProduct[] = [...groupedProducts.values()].map(product => ({
    ...product, grossProfit: product.costMissingCount === 0 ? product.grossProfit : null,
  }));
  const completeProducts = products.filter(product => completeSaleIds.has(product.saleId));
  const totalSales = sales.reduce((sum, sale) => sum + sale.total, 0);
  const pendingAmount = sales.reduce((sum, sale) => sum + sale.pending, 0);
  const grossProfit = completeProducts.reduce((sum, product) => sum + (product.grossProfit ?? 0), 0);
  const costOfGoodsSold = completeProducts.reduce((sum, product) => sum + (product.cost ?? 0), 0);
  const kpis = {
    ...data.kpis, totalSales, transactionCount: sales.length,
    paidCount: sales.filter(sale => sale.status === 'Pagado').length,
    pendingCount: sales.filter(sale => sale.pending > 0).length,
    averageTicket: sales.length ? totalSales / sales.length : 0, pendingAmount,
    collectedToDate: sales.reduce((sum, sale) => sum + sale.collected, 0),
    unitsSold: sales.reduce((sum, sale) => sum + sale.quantity, 0),
    costOfGoodsSold, grossProfit, costAvailableCount: completeSaleIds.size,
    costMissingCount: sales.length - completeSaleIds.size,
    netProfit: grossProfit - data.kpis.expenseTotal,
  };
  return { ...data, kpis, sales, products, topProducts };
}

function changeLabel(current: number, previous: number): string {
  if (previous === 0) return current === 0 ? '0%' : 'Nuevo';
  const change = ((current - previous) / Math.abs(previous)) * 100;
  return (change > 0 ? '+' : '') + change.toFixed(1) + '%';
}

export default function Reports() {
  const { user } = useAuth();
  const canRead = usePermission('ventas', 'read');
  const isMobile = useIsMobile();

  const [filters, setFilters] = useState<ReportFilters>(() => {
    const initialPreset: ReportRangePreset = isMobile ? '7d' : '30d';
    const r = resolvePresetRange(initialPreset);
    return { preset: initialPreset, from: r.from, to: r.to };
  });

  const [report, setReport]       = useState<SalesReportData | null>(null);
  const [previousReport, setPreviousReport] = useState<SalesReportData | null>(null);
  const [selection, setSelection] = useState<ReportSelectionFilters>({ categoryId: 'all', holderId: 'all', status: 'all' });
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState<string | null>(null);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [logoUrl, setLogoUrl]     = useState<string | undefined>(undefined);
  const [productRanking, setProductRanking] = useState<'quantity' | 'revenue' | 'profit'>('quantity');
  const [selectedProduct, setSelectedProduct] = useState<ReportTopProduct | null>(null);
  const previousPeriod = useMemo(() => previousRange(filters.from, filters.to), [filters.from, filters.to]);
  const visibleReport = useMemo(() => report ? selectReportData(report, selection) : null, [report, selection]);
  const visiblePreviousReport = useMemo(() => previousReport ? selectReportData(previousReport, selection) : null, [previousReport, selection]);
  const categoryOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const product of [...(report?.products ?? []), ...(previousReport?.products ?? [])]) options.set(product.categoryId, product.categoryName);
    return [...options].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [report, previousReport]);
  const holderOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const product of [...(report?.products ?? []), ...(previousReport?.products ?? [])]) {
      for (const holder of product.holders) options.set(holder.id, holder.name);
    }
    return [...options].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [report, previousReport]);
  const pagination = usePagination(visibleReport?.sales ?? []);
  const selectionLabels = [
    selection.categoryId !== 'all' ? categoryOptions.find(option => option.id === selection.categoryId)?.name ?? 'Categoría seleccionada' : null,
    selection.holderId !== 'all' ? holderOptions.find(option => option.id === selection.holderId)?.name ?? 'Titular seleccionado' : null,
    selection.status !== 'all' ? selection.status : null,
  ].filter((label): label is string => Boolean(label));
  const exportFiltersLabel = [
    selectionLabels.length ? selectionLabels.join(' · ') : 'Sin filtros adicionales',
    selection.categoryId !== 'all' || selection.holderId !== 'all'
      ? 'Categoría/titular selecciona tickets completos'
      : null,
  ].filter(Boolean).join(' · ');
  const compareSummary = visiblePreviousReport ? {
    rangeLabel: rangeLabel(previousPeriod.from, previousPeriod.to),
    kpis: visiblePreviousReport.kpis,
  } : undefined;

  // Load logo (catalog config) for the PDF header
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const cfgs = await db.list<CatalogConfig>('catalog_configs', user.uid);
        if (cancelled) return;
        setLogoUrl(cfgs[0]?.logoUrl || undefined);
      } catch {
        // non-critical: PDF falls back to text header
      }
    })();
    return () => { cancelled = true; };
  }, [user]);

  // Fetch aggregated report whenever filters change
  useEffect(() => {
    if (!user || !canRead) return;
    if (filters.from > filters.to) {
      setError('La fecha "desde" no puede ser mayor que "hasta"');
      setReport(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      const [currentResult, previousResult] = await Promise.allSettled([
        db.getSalesReport(user.uid, filters.from, filters.to),
        db.getSalesReport(user.uid, previousPeriod.from, previousPeriod.to),
      ]);
      if (cancelled) return;
      if (currentResult.status === 'rejected') {
        console.error('Reports fetch error:', currentResult.reason);
        setError(currentResult.reason instanceof Error ? currentResult.reason.message : 'Error al generar el reporte');
        setReport(null);
        setPreviousReport(null);
      } else {
        setReport(currentResult.value);
        if (previousResult.status === 'fulfilled') setPreviousReport(previousResult.value);
        else {
          console.warn('Previous-period report unavailable:', previousResult.reason);
          setPreviousReport(null);
        }
      }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [user, canRead, filters.from, filters.to, previousPeriod.from, previousPeriod.to]);

  const handlePresetChange = (preset: ReportRangePreset) => {
    if (preset === 'custom') {
      setFilters(prev => ({ ...prev, preset }));
      return;
    }
    const r = resolvePresetRange(preset);
    setFilters({ preset, from: r.from, to: r.to });
  };

  const handleCustomDate = (field: 'from' | 'to', value: string) => {
    setFilters(prev => ({ ...prev, preset: 'custom', [field]: value }));
  };

  const handleSelectionChange = (field: keyof ReportSelectionFilters, value: string) => {
    setSelection(prev => {
      if (field === 'status') return { ...prev, status: value as ReportSelectionFilters['status'] };
      if (field === 'categoryId') return { ...prev, categoryId: value };
      return { ...prev, holderId: value };
    });
  };

  const chartDaily = useMemo(() => {
    if (!visibleReport) return [];
    return visibleReport.daily.map(d => ({
      date:  formatDate(d.date),
      total: roundPrice(d.total),
      count: d.count,
    }));
  }, [visibleReport]);

  const chartPayments = useMemo(() => {
    if (!visibleReport) return [];
    return visibleReport.byPayment
      .filter(p => p.total > 0)
      .map(p => ({
        name:  p.paymentMethod,
        value: roundPrice(p.total),
        count: p.count,
      }));
  }, [visibleReport]);

  const rankedProducts = useMemo(() => {
    if (!visibleReport) return [];
    const value = (product: ReportTopProduct) => productRanking === 'quantity'
      ? product.quantity
      : productRanking === 'revenue'
        ? product.revenue
        : product.grossProfit ?? Number.NEGATIVE_INFINITY;
    return [...visibleReport.topProducts].sort((a, b) => value(b) - value(a));
  }, [visibleReport, productRanking]);

  const selectedProductTickets = useMemo(() => {
    if (!visibleReport || !selectedProduct) return [];
    const matches = visibleReport.products.filter(product => selectedProduct.productId
      ? product.productId === selectedProduct.productId
      : product.productName === selectedProduct.productName);
    const tickets = new Map<string, {
      saleId: string; ticketNumber: string; date: string; client: string | null;
      ticketTotal: number; quantity: number; revenue: number; grossProfit: number | null;
    }>();
    for (const product of matches) {
      const sale = visibleReport.sales.find(row => row.id === product.saleId);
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
  }, [visibleReport, selectedProduct]);

  const topProductsChart = useMemo(() => rankedProducts.slice(0, 10).map(p => ({
    name: p.productName,
    cantidad: p.quantity,
    ingresos: roundPrice(p.revenue),
    ganancia: p.grossProfit === null ? null : roundPrice(p.grossProfit),
  })), [rankedProducts]);

  const handleExportExcel = async () => {
    if (!report || !user || exporting) return;
    setExporting('excel');
    try {
      const fileName = `reporte-ventas-${filters.from}_a_${filters.to}.xlsx`;
      await exportSalesReportToExcel(
        visibleReport ?? report,
        fileName,
        user.currencySymbol || '$',
        rangeLabel(filters.from, filters.to),
        user.businessName,
        exportFiltersLabel,
        compareSummary,
      );
    } catch (err) {
      console.error('Excel export error:', err);
      showToast('No se pudo exportar el archivo Excel.', 'error');
    } finally {
      // Defer state reset to next tick so the spinner is visible briefly
      setTimeout(() => setExporting(null), 250);
    }
  };

  const handleExportPDF = async (mode: 'summary' | 'detail' = 'detail') => {
    if (!report || !user) return;
    setExporting('pdf');
    try {
      await exportSalesReportToPDF(visibleReport ?? report, {
        businessName: user.businessName,
        catalogSlug: user.catalogSlug,
        logoUrl,
        rangeLabel: rangeLabel(filters.from, filters.to),
        currencySymbol: user.currencySymbol || '$',
      }, mode, exportFiltersLabel, compareSummary);
    } catch (err) {
      console.error('PDF export error:', err);
      showToast('No se pudo exportar el PDF.', 'error');
    } finally {
      setTimeout(() => setExporting(null), 250);
    }
  };

  if (!canRead) {
    return (
      <div className="p-8 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 rounded-2xl border border-amber-200 dark:border-amber-800">
        <p className="font-bold">Sin permiso</p>
        <p className="text-sm mt-1">No tenés permiso para ver reportes de ventas.</p>
      </div>
    );
  }

  if (isMobile) {
    return <MobileReports
      filters={filters}
      report={visibleReport}
      previousReport={visiblePreviousReport}
      previousRangeLabel={rangeLabel(previousPeriod.from, previousPeriod.to)}
      selection={selection}
      categoryOptions={categoryOptions}
      holderOptions={holderOptions}
      onSelectionChange={handleSelectionChange}
      onClearSelection={() => setSelection({ categoryId: 'all', holderId: 'all', status: 'all' })}
      loading={loading}
      error={error}
      exporting={exporting}
      onPresetChange={handlePresetChange}
      onCustomDate={handleCustomDate}
      onExportExcel={handleExportExcel}
      onExportPDF={handleExportPDF}
    />;
  }

  return (
    <div className="business-page operational-page space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="text-indigo-600" size={26} />
            Reportes y Analytics
          </h2>
          <p className="text-slate-500 dark:text-slate-400">
            Métricas clave de tus ventas en el período seleccionado
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleExportExcel}
            disabled={!report || exporting !== null}
            className="flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {exporting === 'excel' ? (
              <Loader2 className="animate-spin" size={18} />
            ) : (
              <FileSpreadsheet size={18} />
            )}
            Excel
          </button>
          <button
            onClick={() => handleExportPDF('summary')}
            disabled={!report || exporting !== null}
            className="flex items-center gap-2 px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-xl shadow-lg shadow-rose-500/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {exporting === 'pdf' ? <Loader2 className="animate-spin" size={18} /> : <FileDown size={18} />}
            PDF resumen
          </button>
          <button
            onClick={() => handleExportPDF('detail')}
            disabled={!report || exporting !== null}
            className="flex items-center gap-2 px-4 py-2.5 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded-xl shadow-lg shadow-rose-500/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {exporting === 'pdf' ? <Loader2 className="animate-spin" size={18} /> : <FileDown size={18} />}
            PDF detalle
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white dark:bg-slate-900 p-4 md:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center gap-4">
          <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
            <Calendar size={18} />
            <span className="text-sm font-semibold uppercase tracking-wider">Período</span>
          </div>

          <div className="flex flex-wrap gap-2 flex-1">
            {PRESETS.map(p => (
              <button
                key={p.id}
                onClick={() => handlePresetChange(p.id)}
                className={cn(
                  'px-3.5 py-1.5 rounded-lg text-sm font-semibold border transition-all',
                  filters.preset === p.id
                    ? 'bg-indigo-600 border-indigo-600 text-white shadow-md shadow-indigo-500/20'
                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400',
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {filters.preset === 'custom' && (
            <div className="flex items-center gap-2">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 uppercase">Desde</span>
                <input
                  type="date"
                  value={filters.from}
                  max={todayString()}
                  onChange={e => handleCustomDate('from', e.target.value)}
                  className="pl-16 pr-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                />
              </div>
              <ChevronDown size={14} className="text-slate-400 -rotate-90" />
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 uppercase">Hasta</span>
                <input
                  type="date"
                  value={filters.to}
                  max={todayString()}
                  min={filters.from}
                  onChange={e => handleCustomDate('to', e.target.value)}
                  className="pl-14 pr-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                />
              </div>
            </div>
          )}
        </div>
        <div className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          Mostrando: <span className="font-bold text-slate-700 dark:text-slate-200">{rangeLabel(filters.from, filters.to)}</span>
        </div>
      </div>

      {report && (
        <section aria-label="Filtros del reporte" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Categoría
              <select value={selection.categoryId} onChange={event => setSelection(prev => ({ ...prev, categoryId: event.target.value }))} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                <option value="all">Todas las categorías</option>
                {categoryOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Titular
              <select value={selection.holderId} onChange={event => setSelection(prev => ({ ...prev, holderId: event.target.value }))} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                <option value="all">Todos los titulares</option>
                {holderOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">Estado de cobro
              <select value={selection.status} onChange={event => setSelection(prev => ({ ...prev, status: event.target.value as ReportSelectionFilters['status'] }))} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                <option value="all">Todos los estados</option><option value="Pagado">Pagado</option><option value="Pendiente">Pendiente</option><option value="No Pagado">No pagado</option>
              </select>
            </label>
            <div className="flex items-end">
              <button type="button" onClick={() => setSelection({ categoryId: 'all', holderId: 'all', status: 'all' })} disabled={selection.categoryId === 'all' && selection.holderId === 'all' && selection.status === 'all'} className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200">Limpiar filtros</button>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            {visibleReport?.sales.length ?? 0} tickets · Categoría y titular seleccionan tickets completos con un producto coincidente; estado filtra tickets. Cobros y gastos siguen la fecha real del movimiento.
          </p>
        </section>
      )}

      {/* Error */}
      {error && (
        <div className="p-4 bg-rose-50 dark:bg-rose-900/20 text-rose-700 dark:text-rose-300 rounded-2xl border border-rose-200 dark:border-rose-800 flex items-start gap-3">
          <AlertCircle size={20} className="shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Error al generar el reporte</p>
            <p className="text-sm mt-1">{error}</p>
          </div>
        </div>
      )}

      {/* Loading skeleton */}
      {loading && !report && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="h-28 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
            ))}
          </div>
          <div className="h-72 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
          <div className="h-72 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        </div>
      )}

      {/* Report content */}
      {visibleReport && !loading && (
        <>
          {/* Indicadores conciliados del período */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <KpiCard title="Vendido en el período" value={formatCurrency(roundPrice(visibleReport.kpis.totalSales))} subtitle={`${visibleReport.kpis.transactionCount} tickets · ${visibleReport.kpis.unitsSold} unidades`} icon={Wallet} color="indigo" delay={0} />
            <KpiCard title="Cobrado por fecha de pago" value={formatCurrency(roundPrice(visibleReport.kpis.collectedAmount))} subtitle="Incluye señas y pagos parciales registrados" icon={Receipt} color="emerald" delay={0.05} />
            <KpiCard title="Por cobrar" value={formatCurrency(roundPrice(visibleReport.kpis.pendingAmount))} subtitle={`${visibleReport.kpis.pendingCount} tickets con saldo`} icon={Clock} color="amber" delay={0.1} />
            <KpiCard title="Costo de lo vendido" value={visibleReport.kpis.costAvailableCount ? formatCurrency(roundPrice(visibleReport.kpis.costOfGoodsSold)) : 'Sin datos'} subtitle={`${visibleReport.kpis.costAvailableCount} de ${visibleReport.kpis.transactionCount} tickets con costo histórico`} icon={TrendingUp} color="blue" delay={0.15} />
            <KpiCard title="Ganancia bruta" value={visibleReport.kpis.costAvailableCount ? formatCurrency(roundPrice(visibleReport.kpis.grossProfit)) : 'Sin datos'} subtitle={`Envío excluido · ${visibleReport.kpis.costMissingCount} costos incompletos`} icon={Award} color="emerald" delay={0.2} />
            <KpiCard title="Resultado después de gastos" value={visibleReport.kpis.costAvailableCount ? formatCurrency(roundPrice(visibleReport.kpis.netProfit)) : 'Sin datos'} subtitle={`Gastos pagados: ${formatCurrency(roundPrice(visibleReport.kpis.expenseTotal))}${visibleReport.kpis.costMissingCount ? ` · parcial: ${visibleReport.kpis.costMissingCount} tickets sin costo histórico` : ''}`} icon={BarChart3} color="violet" delay={0.25} />
            <KpiCard title="Envíos cobrados" value={formatCurrency(roundPrice(visibleReport.shippingCollected))} subtitle="Prorrateado según los cobros registrados" icon={Truck} color="blue" delay={0.3} />
          </div>

          {visiblePreviousReport && (
            <section aria-label="Comparación con el período anterior" className="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-4 dark:border-indigo-900/50 dark:bg-indigo-950/20">
              <div className="mb-3">
                <h3 className="font-bold text-slate-900 dark:text-white">Comparación con el período anterior</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Misma duración · {rangeLabel(previousPeriod.from, previousPeriod.to)}</p>
              </div>
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <ComparisonMetric label="Vendido" current={visibleReport.kpis.totalSales} previous={visiblePreviousReport.kpis.totalSales} />
                <ComparisonMetric label="Cobrado" current={visibleReport.kpis.collectedAmount} previous={visiblePreviousReport.kpis.collectedAmount} />
                <ComparisonMetric label="Ganancia bruta" current={visibleReport.kpis.costAvailableCount ? visibleReport.kpis.grossProfit : null} previous={visiblePreviousReport.kpis.costAvailableCount ? visiblePreviousReport.kpis.grossProfit : null} />
                <ComparisonMetric label="Resultado" current={visibleReport.kpis.costAvailableCount ? visibleReport.kpis.netProfit : null} previous={visiblePreviousReport.kpis.costAvailableCount ? visiblePreviousReport.kpis.netProfit : null} />
              </div>
            </section>
          )}

          {/* Top products + Payment distribution */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Ranking de productos */}
            <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-indigo-50 p-6 shadow-[0_14px_40px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 dark:shadow-[0_22px_55px_rgba(2,6,23,0.35)]">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-1">
                <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2"><Award className="text-indigo-600" size={18} />Productos del período</h3>
                <select aria-label="Ordenar productos" value={productRanking} onChange={event => setProductRanking(event.target.value as typeof productRanking)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  <option value="quantity">Unidades vendidas</option><option value="revenue">Importe vendido</option><option value="profit">Ganancia bruta</option>
                </select>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">La ganancia se muestra cuando el costo histórico está completo.</p>
              {rankedProducts.length === 0 ? <div className="h-40 flex items-center justify-center text-slate-400 text-sm">Sin ventas en el período</div> : (
                <div className="space-y-3">{rankedProducts.slice(0, 10).map((p, i) => {
                  const metric = productRanking === 'quantity' ? p.quantity : productRanking === 'revenue' ? p.revenue : p.grossProfit ?? 0;
                  const max = Math.max(1, ...rankedProducts.map(item => productRanking === 'quantity' ? item.quantity : productRanking === 'revenue' ? item.revenue : item.grossProfit ?? 0));
                  const pct = Math.round(Math.max(0, metric) / max * 100);
                  return <motion.button type="button" key={`${p.productId || p.productName}-${i}`} aria-label={`Ver tickets de ${p.productName}`} onClick={() => setSelectedProduct(p)} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05 }} className="w-full rounded-lg text-left focus:outline-none focus:ring-2 focus:ring-indigo-500">
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2 min-w-0"><span className="w-6 h-6 rounded-full bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 text-xs font-black flex items-center justify-center shrink-0">{i + 1}</span><p className="font-semibold text-sm text-slate-900 dark:text-white truncate">{p.productName}</p></div>
                      <div className="text-right shrink-0 ml-3"><p className="text-sm font-bold text-slate-900 dark:text-white">{productRanking === 'quantity' ? `${p.quantity} un.` : productRanking === 'revenue' ? formatCurrency(roundPrice(p.revenue)) : p.grossProfit === null ? 'Sin costo histórico' : formatCurrency(roundPrice(p.grossProfit))}</p><p className="text-[10px] text-slate-500 dark:text-slate-400">{formatCurrency(roundPrice(p.revenue))} en productos</p></div>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 shadow-inner dark:bg-slate-950/80"><motion.div initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ delay: 0.2 + i * 0.05, duration: 0.5 }} className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-400 shadow-[0_0_14px_rgba(99,102,241,0.5)]" /></div>
                  </motion.button>;
                })}</div>
              )}
              {selectedProduct && (
                <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <div><h4 className="font-bold text-slate-900 dark:text-white">Tickets de {selectedProduct.productName}</h4><p className="text-xs text-slate-500 dark:text-slate-400">{selectedProductTickets.length} tickets incluidos</p></div>
                    <button type="button" onClick={() => setSelectedProduct(null)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold dark:border-slate-700">Cerrar</button>
                  </div>
                  <div className="max-h-72 space-y-2 overflow-y-auto">
                    {selectedProductTickets.map(ticket => <a key={ticket.saleId} href={`/ventas?sale=${encodeURIComponent(ticket.saleId)}`} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 hover:border-indigo-400 dark:border-slate-700">
                      <span className="min-w-0"><strong className="block text-xs text-indigo-600 dark:text-indigo-300">{ticket.ticketNumber} · {formatDate(ticket.date)}</strong><span className="block truncate text-xs text-slate-500 dark:text-slate-400">{ticket.client || 'Sin cliente'} · {ticket.quantity} u. · Producto {formatCurrency(roundPrice(ticket.revenue))}</span></span>
                      <span className="shrink-0 text-right"><strong className="block text-xs">{ticket.grossProfit === null ? 'Sin costo' : formatCurrency(roundPrice(ticket.grossProfit))}</strong><span className="text-[10px] text-slate-500">Ticket {formatCurrency(roundPrice(ticket.ticketTotal))}</span></span>
                    </a>)}
                  </div>
                </div>
              )}
            </div>

            {/* Payment methods donut */}
            <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-indigo-50 p-6 shadow-[0_14px_40px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 dark:shadow-[0_22px_55px_rgba(2,6,23,0.35)]">
              <h3 className="font-bold text-slate-900 dark:text-white mb-1">Cobros por medio de pago</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">Importe recibido durante el período seleccionado</p>
              {chartPayments.length === 0 ? (
                <div className="h-60 flex items-center justify-center text-slate-400 text-sm">
                  Sin ventas cobradas en el período
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={260}>
                  <PieChart>
                    <defs>
                      {PIE_COLORS.map((color, idx) => (
                        <linearGradient key={idx} id={`report-payment-gradient-${idx}`} x1="0" y1="0" x2="1" y2="1">
                          <stop offset="0%" stopColor={color} stopOpacity={0.72} />
                          <stop offset="55%" stopColor={color} />
                          <stop offset="100%" stopColor={color} stopOpacity={0.9} />
                        </linearGradient>
                      ))}
                    </defs>
                    <Pie
                      data={chartPayments}
                      cx="50%"
                      cy="53%"
                      innerRadius={55}
                      outerRadius={95}
                      paddingAngle={2}
                      dataKey="value"
                      legendType="none"
                    >
                      {chartPayments.map((_, idx) => (
                        <Cell key={`depth-${idx}`} fill={PIE_DEPTH_COLORS[idx % PIE_DEPTH_COLORS.length]} />
                      ))}
                    </Pie>
                    <Pie
                      data={chartPayments}
                      cx="50%"
                      cy="47%"
                      innerRadius={55}
                      outerRadius={95}
                      paddingAngle={2}
                      dataKey="value"
                    >
                      {chartPayments.map((_, idx) => (
                        <Cell
                          key={`segment-${idx}`}
                          fill={`url(#report-payment-gradient-${idx % PIE_COLORS.length})`}
                          stroke="rgba(255,255,255,0.75)"
                          strokeWidth={1.25}
                        />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(v: number, _name, props) => [
                        formatCurrency(v),
                        `${props.payload.name} (${props.payload.count})`,
                      ]}
                      contentStyle={{
                        backgroundColor: 'rgba(15, 23, 42, 0.96)',
                        border: '1px solid rgba(148,163,184,0.24)',
                        borderRadius: '14px',
                        boxShadow: '0 16px 36px rgba(2,6,23,0.45)',
                        backdropFilter: 'blur(14px)',
                        color: 'white',
                        fontSize: '12px',
                      }}
                    />
                    <Legend
                      formatter={(value) => (
                        <span className="text-xs text-slate-600 dark:text-slate-300">{value}</span>
                      )}
                    />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Daily sales line chart */}
          <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-indigo-50 p-6 shadow-[0_14px_40px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 dark:shadow-[0_22px_55px_rgba(2,6,23,0.35)]">
            <h3 className="font-bold text-slate-900 dark:text-white mb-1">Cobros por fecha de pago</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">Incluye pagos registrados en tickets de períodos anteriores</p>
            {chartDaily.length === 0 || chartDaily.every(d => d.total === 0) ? (
              <div className="h-60 flex items-center justify-center text-slate-400 text-sm">
                Sin datos para graficar
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart data={chartDaily} margin={{ top: 16, right: 16, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="report-payment-area" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#818cf8" stopOpacity={0.42} />
                      <stop offset="60%" stopColor="#6366f1" stopOpacity={0.16} />
                      <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="report-payment-line" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#818cf8" />
                      <stop offset="55%" stopColor="#a78bfa" />
                      <stop offset="100%" stopColor="#34d399" />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="4 6" stroke="rgba(148,163,184,0.14)" />
                  <XAxis
                    dataKey="date"
                    axisLine={{ stroke: 'rgba(148,163,184,0.22)' }}
                    tickLine={false}
                    tick={{ fontSize: 10, fill: '#94a3b8' }}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    tickFormatter={v => formatCurrency(v)}
                    axisLine={false}
                    tickLine={false}
                    tick={{ fontSize: 10, fill: '#94a3b8' }}
                    width={80}
                  />
                  <Tooltip
                    cursor={{ stroke: 'rgba(167,139,250,0.35)', strokeWidth: 1 }}
                    formatter={(v: number) => formatCurrency(v)}
                    contentStyle={{
                      backgroundColor: 'rgba(15, 23, 42, 0.96)',
                      border: '1px solid rgba(148,163,184,0.24)',
                      borderRadius: '14px',
                      boxShadow: '0 16px 36px rgba(2,6,23,0.45)',
                      backdropFilter: 'blur(14px)',
                      color: 'white',
                      fontSize: '12px',
                    }}
                    labelStyle={{ color: '#c4b5fd', fontWeight: 700 }}
                  />
                  <Area
                    type="monotone"
                    dataKey="total"
                    stroke="url(#report-payment-line)"
                    strokeWidth={3}
                    fill="url(#report-payment-area)"
                    activeDot={{ r: 6, fill: '#a78bfa', stroke: '#fff', strokeWidth: 2 }}
                    dot={{ r: 2.5, fill: '#a78bfa', stroke: '#1e1b4b', strokeWidth: 2 }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Top products chart (bar) */}
          {topProductsChart.length > 0 && (
            <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-indigo-50 p-6 shadow-[0_14px_40px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:from-slate-800 dark:via-slate-900 dark:to-slate-950 dark:shadow-[0_22px_55px_rgba(2,6,23,0.35)]">
              <h3 className="font-bold text-slate-900 dark:text-white mb-1">Productos: unidades, importe y ganancia</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">La ganancia se omite si falta costo histórico</p>
              <ResponsiveContainer width="100%" height={260}>
                <LineChart
                  data={topProductsChart}
                  margin={{ top: 10, right: 16, left: 0, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="4 6" stroke="rgba(148,163,184,0.14)" />
                  <XAxis dataKey="name" tick={{ fontSize: 10, fill: 'currentColor' }} className="text-slate-500" />
                  <YAxis yAxisId="left" tick={{ fontSize: 10, fill: 'currentColor' }} className="text-slate-500" />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    tickFormatter={v => formatCurrency(v)}
                    tick={{ fontSize: 10, fill: 'currentColor' }}
                    width={70}
                    className="text-slate-500"
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'rgba(15, 23, 42, 0.96)',
                      border: '1px solid rgba(148,163,184,0.24)',
                      borderRadius: '14px',
                      boxShadow: '0 16px 36px rgba(2,6,23,0.45)',
                      backdropFilter: 'blur(14px)',
                      color: 'white',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ color: '#cbd5e1', fontSize: 12 }} />
                  <Line yAxisId="left" type="monotone" dataKey="cantidad" stroke="#818cf8" strokeWidth={3} dot={{ r: 4, fill: '#a5b4fc', stroke: '#1e1b4b', strokeWidth: 2 }} activeDot={{ r: 6, stroke: '#fff', strokeWidth: 2 }} name="Cantidad" />
                  <Line yAxisId="right" type="monotone" dataKey="ingresos" stroke="#34d399" strokeWidth={3} dot={{ r: 4, fill: '#6ee7b7', stroke: '#064e3b', strokeWidth: 2 }} activeDot={{ r: 6, stroke: '#fff', strokeWidth: 2 }} name="Importe vendido" />
                  <Line yAxisId="right" type="monotone" dataKey="ganancia" stroke="#fbbf24" strokeWidth={3} dot={{ r: 4, fill: '#fde68a', stroke: '#78350f', strokeWidth: 2 }} activeDot={{ r: 6, stroke: '#fff', strokeWidth: 2 }} connectNulls={false} name="Ganancia bruta" />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}

          {/* Ticket detail table */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between"><div><h3 className="font-bold text-slate-900 dark:text-white">Detalle de tickets</h3><p className="text-xs text-slate-500 dark:text-slate-400">{visibleReport.sales.length} tickets en el período · el total final aparece una vez por ticket</p></div></div>
            <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
              <table className="w-full min-w-[1240px] text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 text-xs uppercase font-semibold sticky top-0 z-10"><tr>
                  <th className="px-4 py-3">Ticket</th><th className="px-4 py-3">Fecha</th><th className="px-4 py-3">Cliente / productos</th><th className="px-4 py-3 text-right">Unidades</th><th className="px-4 py-3 text-right">Subtotal</th><th className="px-4 py-3 text-right">Descuento</th><th className="px-4 py-3 text-right">Ajuste</th><th className="px-4 py-3 text-right">Envío</th><th className="px-4 py-3 text-right">Total final</th><th className="px-4 py-3 text-right">Cobrado</th><th className="px-4 py-3 text-right">Saldo</th><th className="px-4 py-3">Medio</th><th className="px-4 py-3">Estado</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {visibleReport.sales.length === 0 ? <tr><td colSpan={13} className="px-6 py-12 text-center text-slate-500 dark:text-slate-400">No hay ventas en el período seleccionado</td></tr> : pagination.rows.map(s => (
                    <tr key={s.id} className="text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap"><a className="font-bold text-indigo-600 hover:underline dark:text-indigo-300" href={`/ventas?sale=${encodeURIComponent(s.id)}`}>{s.ticketNumber}</a></td>
                      <td className="px-4 py-3 whitespace-nowrap dark:text-slate-300">{formatDate(s.date)}</td><td className="px-4 py-3"><span className="block max-w-72 font-medium text-slate-900 dark:text-white">{s.productName}</span><span className="text-xs text-slate-500 dark:text-slate-400">{s.client ?? 'Sin cliente'}</span></td>
                      <td className="px-4 py-3 text-right dark:text-slate-300">{s.quantity}</td><td className="px-4 py-3 text-right dark:text-slate-300">{formatCurrency(roundPrice(s.subtotal))}</td><td className="px-4 py-3 text-right dark:text-slate-300">{formatCurrency(roundPrice(s.discount))}</td><td className="px-4 py-3 text-right dark:text-slate-300">{formatCurrency(roundPrice(s.adjustment))}</td><td className="px-4 py-3 text-right dark:text-slate-300">{formatCurrency(roundPrice(s.shipping))}</td><td className="px-4 py-3 text-right font-bold dark:text-white">{formatCurrency(roundPrice(s.total))}</td><td className="px-4 py-3 text-right dark:text-slate-300">{formatCurrency(roundPrice(s.collected))}</td><td className="px-4 py-3 text-right dark:text-slate-300">{formatCurrency(roundPrice(s.pending))}</td><td className="px-4 py-3"><span className="text-xs text-slate-500 dark:text-slate-400">{s.paymentMethod}</span></td><td className="px-4 py-3">{s.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pagination {...pagination} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

interface ComparisonMetricProps { label: string; current: number | null; previous: number | null; }

function ComparisonMetric({ label, current, previous }: ComparisonMetricProps) {
  const hasData = current !== null && previous !== null;
  const change = hasData ? changeLabel(current, previous) : 'Sin datos de costo';
  const positive = hasData && current >= previous;
  return (
    <div className="rounded-xl border border-indigo-100 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900">
      <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-1 text-sm font-bold text-slate-900 dark:text-white">{current === null ? 'Sin datos' : formatCurrency(roundPrice(current))}</p>
      <p className="text-[11px] text-slate-500 dark:text-slate-400">Anterior {previous === null ? 'Sin datos' : formatCurrency(roundPrice(previous))} · <span className={positive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>{change}</span></p>
    </div>
  );
}

interface KpiCardProps {
  title: string;
  value: string;
  subtitle?: string;
  icon: typeof Wallet;
  color: 'indigo' | 'emerald' | 'amber' | 'blue' | 'rose' | 'violet';
  delay?: number;
}

function KpiCard({ title, value, subtitle, icon: Icon, color, delay = 0 }: KpiCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay }}
      className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm"
    >
      <div className="flex items-center justify-between mb-3">
        <div className={cn(
          'p-2.5 rounded-xl',
          color === 'indigo'  && 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/20 dark:text-indigo-400',
          color === 'emerald' && 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400',
          color === 'amber'   && 'bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400',
          color === 'blue'    && 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400',
          color === 'rose'    && 'bg-rose-50 text-rose-600 dark:bg-rose-900/20 dark:text-rose-400',
          color === 'violet'  && 'bg-violet-50 text-violet-600 dark:bg-violet-900/20 dark:text-violet-400',
        )}>
          <Icon size={20} />
        </div>
      </div>
      <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">{title}</p>
      <p className="text-2xl font-black text-slate-900 dark:text-white mt-1">{value}</p>
      {subtitle && (
        <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">{subtitle}</p>
      )}
    </motion.div>
  );
}
