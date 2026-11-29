import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { usePermission } from '../hooks/usePermission';
import { db } from '../lib/db';
import { CashClosing, CashFlowEntry, Sale, CustomerTransaction } from '../types';
import { formatFinancialAmount as formatCurrency, buildSaleSettlements, isManagedCashEntry } from '../lib/financialSettlement';
import { cn, formatDate, todayString } from '../lib/utils';
import {
  Plus,
  Search,
  Filter,
  Wallet,
  ArrowUpRight,
  ArrowDownRight,
  TrendingUp,
  TrendingDown,
  Edit2,
  Trash2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  ChevronRight,
  History,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import Modal from '../components/Modal';
import { motion } from 'motion/react';
import '../styles/business-redesign.css';
import { exportToExcel, exportToPDF } from '../lib/exportUtils';
import { usePagination } from '../hooks/usePagination';
import Pagination from '../components/Pagination';
import { expenseCategoryKey, getExpenseCategories } from '../lib/expenseCategories';
import NumberField from '../components/NumberField';
import MoneyInput from '../components/MoneyInput';
import { useIsMobile } from '../hooks/useIsMobile';
import MobileCashFlowExperience from '../components/cashflow/MobileCashFlowExperience';
import { useSearchParams } from 'react-router-dom';

const CASH_FLOW_COLUMNS = 'id,user_id,date,created_at,type,source,description,category,amount,payment_method,status,sale_id,financial_command_id,notes';
const SETTLEMENT_SALE_COLUMNS = 'id,total,status,date,client,product_name';
const SETTLEMENT_TRANSACTION_COLUMNS = 'id,customer_id,type,amount,related_sale_id';
const CASH_CLOSING_COLUMNS = 'id,user_id,date,expected_cash,counted_cash,difference,notes,created_at';

type PeriodPreset = 'today' | 'week' | 'month' | 'custom' | 'history';
type PeriodRange = { from: string; to: string };
type MethodFilter = CashFlowEntry['paymentMethod'] | '__other';
type PendingSaleDetail = {
  id: string;
  date: string;
  client?: string;
  productName: string;
  pending: number;
};

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function resolvePeriodRange(preset: PeriodPreset, from: string, to: string, today = todayString()): PeriodRange {
  if (preset === 'custom') return { from, to };
  if (preset === 'history') return { from: '', to: today };
  const [year, month, day] = today.split('-').map(Number);
  const end = new Date(year, month - 1, day);
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'week') {
    const start = new Date(end);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return { from: dateKey(start), to: today };
  }
  return { from: dateKey(new Date(year, month - 1, 1)), to: today };
}

function periodLabel(preset: PeriodPreset, range: PeriodRange): string {
  if (preset === 'today') return `Hoy · ${formatDate(range.to)}`;
  if (preset === 'week') return `Esta semana · ${formatDate(range.from)}–${formatDate(range.to)}`;
  if (preset === 'month') return `Este mes · ${formatDate(range.from)}–${formatDate(range.to)}`;
  if (preset === 'history') return `Historial hasta ${formatDate(range.to)}`;
  return range.from === range.to
    ? formatDate(range.from)
    : `${formatDate(range.from)}–${formatDate(range.to)}`;
}

function sumEntries(entries: CashFlowEntry[], predicate: (entry: CashFlowEntry) => boolean): number {
  return entries.reduce((total, entry) => total + (predicate(entry) ? entry.amount : 0), 0);
}

export default function CashFlow() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [requestedMovementId] = useState(() => searchParams.get('movement'));
  const didScrollToRequestedMovement = useRef(false);
  const isMobile = useIsMobile();
  const { user, refetchToken } = useAuth();
  const canWrite = usePermission('caja', 'write');
  const [entries, setEntries] = useState<CashFlowEntry[]>([]);
  const [pendingSales, setPendingSales] = useState(0);
  const [pendingSaleDetails, setPendingSaleDetails] = useState<PendingSaleDetail[]>([]);
  const [closings, setClosings] = useState<CashClosing[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState<MethodFilter | ''>('');
  const [statusFilter, setStatusFilter] = useState<'all' | CashFlowEntry['status']>('all');
  const [originFilter, setOriginFilter] = useState('');
  const [minimumAmount, setMinimumAmount] = useState('');
  const [maximumAmount, setMaximumAmount] = useState('');
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('month');
  const [customFrom, setCustomFrom] = useState(todayString());
  const [customTo, setCustomTo] = useState(todayString());
  const [isClosingHistoryOpen, setIsClosingHistoryOpen] = useState(false);
  const [isPendingSalesOpen, setIsPendingSalesOpen] = useState(false);
  const expenseCategories = useMemo(() => getExpenseCategories(entries), [entries]);
  const categories = useMemo(() => [...new Map(entries.map(entry => {
    const label = entry.category?.trim() || 'Sin categoría';
    return [expenseCategoryKey(label), label] as const;
  })).entries()].map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es-AR')), [entries]);
  const paymentMethods = useMemo(() => [...new Set(entries.map(entry => entry.paymentMethod || 'Otro'))]
    .sort((a, b) => a.localeCompare(b, 'es-AR')), [entries]);
  const origins = useMemo(() => [...new Set(entries.map(entry => entry.source || 'Manual'))]
    .sort((a, b) => a.localeCompare(b, 'es-AR')), [entries]);
  const deferredSearch = useDeferredValue(search);
  const periodRange = useMemo(
    () => resolvePeriodRange(periodPreset, customFrom, customTo),
    [periodPreset, customFrom, customTo],
  );
  const selectedPeriodLabel = useMemo(
    () => periodLabel(periodPreset, periodRange),
    [periodPreset, periodRange],
  );
  
  // Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingEntry, setEditingEntry] = useState<CashFlowEntry | null>(null);
  const [modalType, setModalType] = useState<'Ingreso' | 'Gasto'>('Ingreso');
  const [openMobileExpense, setOpenMobileExpense] = useState(false);
  const [isClosingOpen, setIsClosingOpen] = useState(false);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [countedCash, setCountedCash] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [formData, setFormData] = useState<Partial<CashFlowEntry>>({
    date: todayString(),
    description: '',
    category: 'Otros',
    amount: 0,
    paymentMethod: 'Efectivo',
    status: 'Pagado',
    notes: ''
  });

  const clearAdvancedFilters = () => {
    setSearch('');
    setTypeFilter('all');
    setCategoryFilter('');
    setMethodFilter('');
    setStatusFilter('all');
    setOriginFilter('');
    setMinimumAmount('');
    setMaximumAmount('');
  };

  const resetForm = () => {
    setFormData({
      date: todayString(),
      description: '',
      category: 'Otros',
      amount: 0,
      paymentMethod: 'Efectivo',
      status: 'Pagado',
      notes: ''
    });
    setEditingEntry(null);
  };

  useEffect(() => {
    if (searchParams.get('action') !== 'expense' || !canWrite) return;
    resetForm();
    setModalType('Gasto');
    if (isMobile) setOpenMobileExpense(true);
    else setIsModalOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete('action');
    setSearchParams(next, { replace: true });
  }, [canWrite, isMobile, searchParams, setSearchParams]);

  useEffect(() => {
    if (!requestedMovementId || searchParams.get('movement') !== requestedMovementId || loading || !entries.some((entry) => entry.id === requestedMovementId)) return;
    setTypeFilter('all');
    setCategoryFilter('');
    setMethodFilter('');
    setStatusFilter('all');
    setOriginFilter('');
    setMinimumAmount('');
    setMaximumAmount('');
    setPeriodPreset('history');
    setSearch(requestedMovementId);
    const next = new URLSearchParams(searchParams);
    next.delete('movement');
    setSearchParams(next, { replace: true });
  }, [entries, loading, requestedMovementId, searchParams, setSearchParams]);

  const handleCashClosing = async (event: React.FormEvent, expectedCash: number) => {
    event.preventDefault();
    if (!user || saving || countedCash.trim() === '') return;
    const counted = Number(countedCash);
    if (!Number.isFinite(counted) || counted < 0) return;

    setSaving(true);
    try {
      const closing = await db.create<CashClosing>('cash_closings', {
        id: crypto.randomUUID(),
        ownerUid: user.uid,
        date: todayString(),
        expectedCash,
        countedCash: counted,
        difference: counted - expectedCash,
        notes: closingNotes.trim() || undefined,
        createdAt: new Date().toISOString(),
      });
      setClosings(previous => [closing, ...previous].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      setIsClosingOpen(false);
      setCountedCash('');
      setClosingNotes('');
    } finally {
      setSaving(false);
    }
  };

  const isSaleManagedEntry = isManagedCashEntry;

  const loadFinancialData = async () => {
    const [cash, sales, transactions, cashClosings] = await Promise.all([
      db.listAllColumns<CashFlowEntry>('cash_flow', user!.uid, CASH_FLOW_COLUMNS),
      db.listAllColumns<Sale>('sales', user!.uid, SETTLEMENT_SALE_COLUMNS),
      db.listAllColumns<CustomerTransaction>('customer_transactions', user!.uid, SETTLEMENT_TRANSACTION_COLUMNS),
      db.listAllColumns<CashClosing>('cash_closings', user!.uid, CASH_CLOSING_COLUMNS),
    ]);
    const settlements = buildSaleSettlements(sales, transactions);
    // Receivables are not cash. Count only invoices without a pending cash row.
    const represented = new Set(cash.filter(entry => entry.status === 'Pendiente' && entry.type === 'Ingreso').map(entry => entry.saleId));
    const pendingDetails = sales.flatMap(sale => {
      const pending = settlements.get(sale.id)?.pending ?? 0;
      if (represented.has(sale.id) || pending <= 0) return [];
      return [{
        id: sale.id,
        date: sale.date,
        client: sale.client,
        productName: sale.productName,
        pending,
      }];
    }).sort((a, b) => b.date.localeCompare(a.date));
    const pending = pendingDetails.reduce((sum, sale) => sum + sale.pending, 0);
    return { cash, pending, pendingDetails, cashClosings };
  };

  const handleToggleStatus = async (entry: CashFlowEntry) => {
    if (!user) return;
    if (isSaleManagedEntry(entry)) {
      alert('Los movimientos generados por ventas se gestionan desde la pantalla de Ventas o Cuenta Corriente.');
      return;
    }
    const newStatus = entry.status === 'Pagado' ? 'Pendiente' : 'Pagado';
    await db.update('cash_flow', entry.id, { status: newStatus });
    fetchData();
  };

  const fetchData = async () => {
    if (!user) return;
    try {
      const { cash: cf, pending, pendingDetails, cashClosings } = await loadFinancialData();
      setPendingSales(pending);
      setPendingSaleDetails(pendingDetails);
      setClosings(cashClosings.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      setLoadError(null);
      setEntries(cf.sort((a, b) => {
        const dc = b.date.localeCompare(a.date);
        if (dc !== 0) return dc;
        return new Date(b.createdAt || '').getTime() - new Date(a.createdAt || '').getTime();
      }));
    } catch (err) {
      console.error('[CashFlow] fetchData error:', err);
      setLoadError('No se pudieron verificar los cobros y pendientes.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const { cash: cf, pending, pendingDetails, cashClosings } = await loadFinancialData();
        if (cancelled) return;
        setPendingSales(pending);
        setPendingSaleDetails(pendingDetails);
        setClosings(cashClosings.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
        setLoadError(null);
        setEntries(cf.sort((a, b) => {
          const dc = b.date.localeCompare(a.date);
          if (dc !== 0) return dc;
          return new Date(b.createdAt || '').getTime() - new Date(a.createdAt || '').getTime();
        }));
      } catch (err) {
        if (cancelled) return;
        console.error('[CashFlow] fetch error:', err);
        setLoadError('No se pudieron verificar los cobros y pendientes.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [user, refetchToken]);

  const handleDelete = async (id: string) => {
    const entry = entries.find(item => item.id === id);
    if (entry && isSaleManagedEntry(entry)) {
      alert('Los movimientos generados por ventas se eliminan desde la venta o el cobro que los originó.');
      return;
    }
    if (!confirm('¿Estás seguro de eliminar este registro?')) return;
    await db.delete('cash_flow', id);
    fetchData();
  };

  const handleMobileDelete = async (entry: CashFlowEntry) => {
    if (!canWrite || isSaleManagedEntry(entry)) return;
    await db.delete('cash_flow', entry.id);
    fetchData();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || saving) return;
    setSaving(true);

    try {
      const entryData = {
        ...formData,
        type: modalType,
        // Preserve original source when editing; set default for new entries
        source: editingEntry ? editingEntry.source : (modalType === 'Ingreso' ? 'Manual' : 'Gasto'),
        ownerUid: user.uid
      } as CashFlowEntry;

      if (editingEntry) {
        if (isSaleManagedEntry(editingEntry)) {
          alert('Los movimientos generados por ventas se editan desde el flujo que los originó.');
          return;
        }
        await db.update('cash_flow', editingEntry.id, entryData);
      } else {
        // Idempotency: reject duplicate within 5 seconds (same type/amount/description/date)
        const fiveSecondsAgo = new Date(Date.now() - 5000).toISOString();
        const potentialDuplicate = entries.find(en =>
          en.type === modalType &&
          en.amount === (formData.amount || 0) &&
          en.description === formData.description &&
          en.date === formData.date &&
          en.createdAt && en.createdAt > fiveSecondsAgo
        );
        if (potentialDuplicate) {
          alert('Se detectó un registro idéntico creado hace menos de 5 segundos. Operación cancelada para evitar duplicados.');
          return;
        }

        await db.create('cash_flow', {
          ...entryData,
          id: crypto.randomUUID(),
          createdAt: new Date().toISOString()
        });
      }

      setIsModalOpen(false);
      resetForm();
      fetchData();
    } finally {
      setSaving(false);
    }
  };

  const {
    availableBank,
    availableCash,
    availableOther,
    expectedCash,
    latestClosing,
    filteredEntries,
    periodCollected,
    periodExpenses,
    periodDifference,
    pendingCashIncome,
    totalPendingExpenses,
    totalPendingIncome,
    filteredPaidIncome,
    filteredPaidExpenses,
    filteredDifference,
    filteredPendingIncome,
    filteredPendingExpenses,
  } = useMemo(() => {
    const searchValue = deferredSearch.toLowerCase();
    const today = todayString();
    const currentLedger = entries.filter(entry => entry.date <= today);
    const paidLedger = currentLedger.filter(entry => entry.status === 'Pagado');
    const cashIncome = sumEntries(paidLedger, entry => entry.type === 'Ingreso' && entry.paymentMethod === 'Efectivo');
    const cashExpenses = sumEntries(paidLedger, entry => entry.type === 'Gasto' && entry.paymentMethod === 'Efectivo');
    const bankIncome = sumEntries(paidLedger, entry => entry.type === 'Ingreso' && entry.paymentMethod === 'Transferencia');
    const bankExpenses = sumEntries(paidLedger, entry => entry.type === 'Gasto' && entry.paymentMethod === 'Transferencia');
    const availableCash = cashIncome - cashExpenses;
    const availableBank = bankIncome - bankExpenses;
    const netBalance = sumEntries(paidLedger, entry => entry.type === 'Ingreso') - sumEntries(paidLedger, entry => entry.type === 'Gasto');
    const availableOther = netBalance - availableCash - availableBank;
    const latestClosing = [...closings].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
    const cashSinceClosing = latestClosing ? currentLedger.reduce((total, entry) => {
      if (entry.status !== 'Pagado' || entry.paymentMethod !== 'Efectivo') return total;
      const occurredAfterClosing = entry.createdAt
        ? entry.createdAt > latestClosing.createdAt
        : entry.date > latestClosing.date;
      if (!occurredAfterClosing) return total;
      return total + (entry.type === 'Ingreso' ? entry.amount : -entry.amount);
    }, 0) : 0;
    const expectedCash = latestClosing ? latestClosing.countedCash + cashSinceClosing : availableCash;

    const periodEntries = entries.filter(entry =>
      (!periodRange.from || entry.date >= periodRange.from) && entry.date <= periodRange.to,
    );
    const periodPaidEntries = periodEntries.filter(entry => entry.status === 'Pagado');
    const periodCollected = sumEntries(periodPaidEntries, entry => entry.type === 'Ingreso');
    const periodExpenses = sumEntries(periodPaidEntries, entry => entry.type === 'Gasto');
    const periodDifference = periodCollected - periodExpenses;
    const pendingCashIncome = sumEntries(currentLedger, entry => entry.type === 'Ingreso' && entry.status === 'Pendiente');
    const totalPendingExpenses = sumEntries(currentLedger, entry => entry.type === 'Gasto' && entry.status === 'Pendiente');
    const totalPendingIncome = pendingSales + pendingCashIncome;
    const minimum = minimumAmount.trim() === '' ? null : Number(minimumAmount);
    const maximum = maximumAmount.trim() === '' ? null : Number(maximumAmount);
    const effectiveStatus = typeFilter === 'pendientes' ? 'Pendiente' : statusFilter;
    const filteredEntries = periodEntries.filter(entry => {
      const matchesSearch =
        entry.id.toLowerCase().includes(searchValue) ||
        entry.description.toLowerCase().includes(searchValue) ||
        entry.category.toLowerCase().includes(searchValue) ||
        (entry.source || '').toLowerCase().includes(searchValue);
      const matchesType =
        typeFilter === 'all' ||
        typeFilter === 'pendientes' ||
        (typeFilter === 'ingresos' && entry.type === 'Ingreso') ||
        (typeFilter === 'gastos' && entry.type === 'Gasto');
      const matchesCategory = !categoryFilter || expenseCategoryKey(entry.category) === categoryFilter;
      const matchesMethod = !methodFilter || (methodFilter === '__other'
        ? entry.paymentMethod !== 'Efectivo' && entry.paymentMethod !== 'Transferencia'
        : entry.paymentMethod === methodFilter);
      const matchesStatus = effectiveStatus === 'all' || entry.status === effectiveStatus;
      const matchesOrigin = !originFilter || (entry.source || 'Manual') === originFilter;
      const matchesMinimum = minimum === null || (Number.isFinite(minimum) && entry.amount >= minimum);
      const matchesMaximum = maximum === null || (Number.isFinite(maximum) && entry.amount <= maximum);
      return matchesSearch && matchesType && matchesCategory && matchesMethod && matchesStatus
        && matchesOrigin && matchesMinimum && matchesMaximum;
    });
    const filteredPaidIncome = sumEntries(filteredEntries, entry => entry.type === 'Ingreso' && entry.status === 'Pagado');
    const filteredPaidExpenses = sumEntries(filteredEntries, entry => entry.type === 'Gasto' && entry.status === 'Pagado');
    const filteredDifference = filteredPaidIncome - filteredPaidExpenses;
    const filteredPendingIncome = sumEntries(filteredEntries, entry => entry.type === 'Ingreso' && entry.status === 'Pendiente');
    const filteredPendingExpenses = sumEntries(filteredEntries, entry => entry.type === 'Gasto' && entry.status === 'Pendiente');

    return {
      availableBank,
      availableCash,
      availableOther,
      expectedCash,
      latestClosing,
      filteredEntries,
      periodCollected,
      periodExpenses,
      periodDifference,
      pendingCashIncome,
      totalPendingExpenses,
      totalPendingIncome,
      filteredPaidIncome,
      filteredPaidExpenses,
      filteredDifference,
      filteredPendingIncome,
      filteredPendingExpenses,
    };
  }, [categoryFilter, closings, deferredSearch, entries, maximumAmount, methodFilter, minimumAmount, originFilter, pendingSales, periodRange, statusFilter, typeFilter]);
  const pagination = usePagination(filteredEntries);

  useEffect(() => {
    if (!requestedMovementId || didScrollToRequestedMovement.current || loading || !filteredEntries.some((entry) => entry.id === requestedMovementId)) return;
    didScrollToRequestedMovement.current = true;
    window.requestAnimationFrame(() => {
      document.getElementById(`cash-flow-movement-${requestedMovementId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [filteredEntries, loading, requestedMovementId]);

  const scrollToResults = () => window.requestAnimationFrame(() => {
    document.getElementById('cash-flow-results')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  const showBalanceMethod = (method: MethodFilter) => {
    setPeriodPreset('history');
    setTypeFilter('all');
    setStatusFilter('Pagado');
    setMethodFilter(method);
    setCategoryFilter('');
    setOriginFilter('');
    setMinimumAmount('');
    setMaximumAmount('');
    setSearch('');
    scrollToResults();
  };

  const showPendingCashMovements = (type: 'all' | 'ingresos' | 'gastos') => {
    setPeriodPreset('history');
    setTypeFilter(type);
    setStatusFilter('Pendiente');
    setMethodFilter('');
    setCategoryFilter('');
    setOriginFilter('');
    setMinimumAmount('');
    setMaximumAmount('');
    setSearch('');
    scrollToResults();
  };

  const handleExport = async (format: 'excel' | 'pdf') => {
    if (!user || exporting) return;
    setExporting(format);
    const generatedAt = todayString();
    const methodLabel = methodFilter === '__other' ? 'Otros medios' : methodFilter;
    const statusLabel = typeFilter === 'pendientes' ? 'Pendiente' : statusFilter;
    const filterDetails = [
      typeFilter === 'all' || typeFilter === 'pendientes' ? null : typeFilter === 'ingresos' ? 'Tipo: Ingresos' : 'Tipo: Gastos',
      categoryFilter ? `Categoría: ${categories.find(category => category.value === categoryFilter)?.label ?? categoryFilter}` : null,
      methodLabel ? `Medio: ${methodLabel}` : null,
      statusLabel === 'all' ? null : `Estado: ${statusLabel}`,
      originFilter ? `Origen: ${originFilter}` : null,
      minimumAmount.trim() ? `Desde ${formatCurrency(Number(minimumAmount))}` : null,
      maximumAmount.trim() ? `Hasta ${formatCurrency(Number(maximumAmount))}` : null,
      deferredSearch.trim() ? `Búsqueda: ${deferredSearch.trim()}` : null,
    ].filter(Boolean).join(' · ');
    const filterSummary = `${selectedPeriodLabel} · ${filterDetails || 'Sin filtros adicionales'}`;
    const rows = filteredEntries.map((entry) => ({
      fecha: formatDate(entry.date),
      tipo: entry.type,
      descripcion: entry.description,
      categoria: entry.category,
      metodo: entry.paymentMethod,
      monto: entry.amount,
      estado: entry.status,
      origen: entry.source ?? 'Manual',
    }));
    const summaryRows: Array<[string, string]> = [
      ['Movimientos filtrados', String(filteredEntries.length)],
      ['Ingresos pagados', formatCurrency(filteredPaidIncome)],
      ['Gastos pagados', formatCurrency(filteredPaidExpenses)],
      ['Diferencia pagada', formatCurrency(filteredDifference)],
      ['Ingresos pendientes de Caja', formatCurrency(filteredPendingIncome)],
      ['Gastos pendientes', formatCurrency(filteredPendingExpenses)],
    ];

    try {
      if (format === 'excel') {
        await exportToExcel(rows, [
          { header: 'Fecha', value: row => row.fecha, width: 14 },
          { header: 'Tipo', value: row => row.tipo, width: 12 },
          { header: 'Descripción', value: row => row.descripcion, width: 34 },
          { header: 'Categoría', value: row => row.categoria, width: 20 },
          { header: 'Método de pago', value: row => row.metodo, width: 18 },
          { header: 'Monto', value: row => row.monto, width: 16 },
          { header: 'Estado', value: row => row.estado, width: 14 },
          { header: 'Origen', value: row => row.origen, width: 16 },
        ], `flujo-de-caja-${generatedAt}.xlsx`, 'Flujo de caja', {
          currencySymbol: user.currencySymbol,
          summary: [
            { label: 'Negocio', value: user.businessName },
            { label: 'Período y filtros', value: filterSummary },
            ...summaryRows.map(([label, value]) => ({ label, value })),
          ],
        });
      } else {
        await exportToPDF({
          businessName: user.businessName,
          currencySymbol: user.currencySymbol,
          rangeLabel: selectedPeriodLabel,
        }, {
          title: 'Informe de flujo de caja',
          filtersLabel: filterDetails || 'Sin filtros adicionales',
          summaryRows,
          orientation: 'landscape',
          columns: [
            { header: 'Fecha', dataKey: 'fecha' },
            { header: 'Tipo', dataKey: 'tipo' },
            { header: 'Descripción', dataKey: 'descripcion' },
            { header: 'Categoría', dataKey: 'categoria' },
            { header: 'Método', dataKey: 'metodo' },
            { header: 'Monto', dataKey: 'montoTexto' },
            { header: 'Estado', dataKey: 'estado' },
            { header: 'Origen', dataKey: 'origen' },
          ],
          rows: rows.map((row) => ({ ...row, montoTexto: formatCurrency(row.monto) })),
          fileName: `flujo-de-caja-${generatedAt}.pdf`,
        });
      }
    } finally {
      setExporting(null);
    }
  };

  if (loadError) return <div role="alert" className="p-6"><p>{loadError}</p><button onClick={fetchData}>Reintentar</button></div>;

  if (isMobile) return <MobileCashFlowExperience
    entries={entries}
    filteredEntries={filteredEntries}
    expenseCategories={expenseCategories}
    categories={categories}
    paymentMethods={paymentMethods}
    origins={origins}
    pendingSales={pendingSales}
    pendingSaleDetails={pendingSaleDetails}
    closings={closings}
    periodPreset={periodPreset}
    selectedPeriodLabel={selectedPeriodLabel}
    customFrom={customFrom}
    customTo={customTo}
    periodCollected={periodCollected}
    periodExpenses={periodExpenses}
    periodDifference={periodDifference}
    pendingCashIncome={pendingCashIncome}
    totalPendingIncome={totalPendingIncome}
    totalPendingExpenses={totalPendingExpenses}
    filteredPaidIncome={filteredPaidIncome}
    filteredPaidExpenses={filteredPaidExpenses}
    filteredDifference={filteredDifference}
    filteredPendingIncome={filteredPendingIncome}
    filteredPendingExpenses={filteredPendingExpenses}
    availableCash={availableCash}
    availableBank={availableBank}
    availableOther={availableOther}
    expectedCash={expectedCash}
    latestClosing={latestClosing}
    canWrite={canWrite}
    saving={saving}
    exporting={exporting}
    search={search}
    onSearchChange={setSearch}
    typeFilter={typeFilter}
    onTypeFilterChange={value => { setTypeFilter(value); if (value !== 'pendientes') setStatusFilter('all'); }}
    categoryFilter={categoryFilter}
    onCategoryFilterChange={setCategoryFilter}
    methodFilter={methodFilter}
    onMethodFilterChange={setMethodFilter}
    statusFilter={statusFilter}
    onStatusFilterChange={value => { setStatusFilter(value); setTypeFilter('all'); }}
    originFilter={originFilter}
    onOriginFilterChange={setOriginFilter}
    minimumAmount={minimumAmount}
    onMinimumAmountChange={setMinimumAmount}
    maximumAmount={maximumAmount}
    onMaximumAmountChange={setMaximumAmount}
    onClearFilters={clearAdvancedFilters}
    onPeriodPresetChange={setPeriodPreset}
    onCustomFromChange={value => { setCustomFrom(value); if (customTo < value) setCustomTo(value); }}
    onCustomToChange={setCustomTo}
    onBalanceMethodClick={showBalanceMethod}
    onPendingCashClick={showPendingCashMovements}
    currencySymbol={user?.currencySymbol}
    formData={formData}
    onFormDataChange={setFormData}
    modalType={modalType}
    onModalTypeChange={setModalType}
    editingEntry={editingEntry}
    onEditingEntryChange={setEditingEntry}
    countedCash={countedCash}
    onCountedCashChange={setCountedCash}
    closingNotes={closingNotes}
    onClosingNotesChange={setClosingNotes}
    onSave={event => { void handleSave(event); }}
    onCloseCash={event => { void handleCashClosing(event, expectedCash); }}
    onToggleStatus={entry => { void handleToggleStatus(entry); }}
    onDelete={entry => { void handleMobileDelete(entry); }}
    onExport={format => { void handleExport(format); }}
    openExpenseRequest={openMobileExpense}
  />;

  return (
    <div className="business-page operational-page space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Flujo de Caja</h2>
          <p className="text-slate-500 dark:text-slate-400">Ingresos, gastos y saldos registrados</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setIsClosingHistoryOpen(true)} className="min-h-11 inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <History size={17} /> Historial de cierres
          </button>
          <button type="button" onClick={() => void handleExport('excel')} disabled={exporting !== null} className="min-h-11 inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <FileSpreadsheet size={17} /> {exporting === 'excel' ? 'Generando…' : 'Excel'}
          </button>
          <button type="button" onClick={() => void handleExport('pdf')} disabled={exporting !== null} className="min-h-11 inline-flex items-center gap-2 rounded-xl bg-slate-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50 dark:bg-slate-700">
            <Download size={17} /> {exporting === 'pdf' ? 'Generando…' : 'PDF'}
          </button>
          <button type="button" onClick={() => { setCountedCash(''); setClosingNotes(''); setIsClosingOpen(true); }} disabled={!canWrite} title={!canWrite ? 'Sin permiso' : undefined} className="min-h-11 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
            <ClipboardCheck size={17} /> Cerrar caja
          </button>
          <button type="button" onClick={() => { resetForm(); setModalType('Ingreso'); setIsModalOpen(true); }} disabled={!canWrite} title={!canWrite ? 'Sin permiso' : undefined} className="min-h-11 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
            <Plus size={17} /> Ingreso manual
          </button>
          <button type="button" onClick={() => { resetForm(); setModalType('Gasto'); setIsModalOpen(true); }} disabled={!canWrite} title={!canWrite ? 'Sin permiso' : undefined} className="min-h-11 inline-flex items-center gap-2 rounded-xl bg-rose-600 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
            <Plus size={17} /> Gasto
          </button>
        </div>
      </div>

      <section aria-label="Período de los movimientos" className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="w-full sm:w-56">
          <label htmlFor="cash-flow-period" className="mb-1 block text-sm font-semibold">Período</label>
          <select id="cash-flow-period" value={periodPreset} onChange={event => setPeriodPreset(event.target.value as PeriodPreset)} className="min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            <option value="today">Hoy</option>
            <option value="week">Esta semana</option>
            <option value="month">Este mes</option>
            <option value="custom">Personalizado</option>
            <option value="history">Historial</option>
          </select>
        </div>
        {periodPreset === 'custom' && <>
          <div className="w-full sm:w-44"><label htmlFor="cash-flow-from" className="mb-1 block text-sm font-semibold">Desde</label><input id="cash-flow-from" type="date" max={todayString()} value={customFrom} onChange={event => { setCustomFrom(event.target.value); if (customTo < event.target.value) setCustomTo(event.target.value); }} className="min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></div>
          <div className="w-full sm:w-44"><label htmlFor="cash-flow-to" className="mb-1 block text-sm font-semibold">Hasta</label><input id="cash-flow-to" type="date" min={customFrom} max={todayString()} value={customTo} onChange={event => setCustomTo(event.target.value)} className="min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></div>
        </>}
        <p className="text-sm text-slate-500 dark:text-slate-400">Mostrando: <strong className="text-slate-800 dark:text-slate-200">{selectedPeriodLabel}</strong></p>
      </section>

      <section aria-labelledby="registered-balance-title" className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 id="registered-balance-title" className="text-base font-semibold">Saldo registrado de caja</h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Saldo pagado acumulado hasta el {formatDate(todayString())}</p>
          </div>
          <p className={cn('text-3xl font-bold tabular-nums', availableCash + availableBank + availableOther >= 0 ? 'text-slate-900 dark:text-white' : 'text-rose-600 dark:text-rose-400')}>
            {formatCurrency(availableCash + availableBank + availableOther)}
          </p>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-2 border-t border-slate-100 pt-4 dark:border-slate-800 sm:grid-cols-3">
          {([
            ['Efectivo', availableCash, 'Efectivo' as MethodFilter],
            ['Transferencias', availableBank, 'Transferencia' as MethodFilter],
            ['Otros medios', availableOther, '__other' as MethodFilter],
          ] as const).map(([label, amount, method]) => <button key={label} type="button" onClick={() => showBalanceMethod(method)} className="flex min-h-12 items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 dark:hover:bg-slate-800" aria-label={`Ver movimientos de ${label}: ${formatCurrency(amount)}`}>
            <span className="text-sm text-slate-600 dark:text-slate-300">{label}</span><span className="font-semibold tabular-nums">{formatCurrency(amount)}</span><ChevronRight size={16} className="shrink-0 text-slate-400" />
          </button>)}
        </div>
      </section>

      <section aria-label={`Movimientos de ${selectedPeriodLabel}`} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"><div className="flex items-center gap-2 text-sm font-semibold text-slate-600 dark:text-slate-300"><ArrowUpRight size={17} className="text-emerald-600" /> Entró en el período</div><p className="mt-2 text-xl font-bold tabular-nums">{formatCurrency(periodCollected)}</p></div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"><div className="flex items-center gap-2 text-sm font-semibold text-slate-600 dark:text-slate-300"><ArrowDownRight size={17} className="text-rose-600" /> Salió en el período</div><p className="mt-2 text-xl font-bold tabular-nums">{formatCurrency(periodExpenses)}</p></div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"><div className="flex items-center gap-2 text-sm font-semibold text-slate-600 dark:text-slate-300"><Wallet size={17} /> Diferencia</div><p className={cn('mt-2 text-xl font-bold tabular-nums', periodDifference < 0 && 'text-rose-600 dark:text-rose-400')}>{formatCurrency(periodDifference)}</p></div>
      </section>

      <section aria-label="Saldos pendientes" className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="font-semibold">Por cobrar</h3><strong className="text-lg tabular-nums">{formatCurrency(totalPendingIncome)}</strong></div>
          <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-100 pt-3 dark:border-slate-800 sm:grid-cols-2">
            <button type="button" onClick={() => setIsPendingSalesOpen(true)} className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800"><span>Ventas · {pendingSaleDetails.length}</span><span className="flex items-center gap-1 font-semibold tabular-nums">{formatCurrency(pendingSales)} <ChevronRight size={15} /></span></button>
            <button type="button" onClick={() => showPendingCashMovements('ingresos')} className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800"><span>Caja pendiente</span><span className="flex items-center gap-1 font-semibold tabular-nums">{formatCurrency(pendingCashIncome)} <ChevronRight size={15} /></span></button>
          </div>
        </div>
        <button type="button" onClick={() => showPendingCashMovements('gastos')} className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800">
          <span className="flex items-center justify-between gap-3"><span className="font-semibold">Por pagar</span><span className="flex items-center gap-1 text-sm font-semibold">Ver detalle <ChevronRight size={15} /></span></span>
          <strong className="mt-2 block text-lg tabular-nums">{formatCurrency(totalPendingExpenses)}</strong>
        </button>
      </section>

      <section aria-label="Filtros de movimientos" className="space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <label className="relative block flex-1"><span className="sr-only">Buscar movimientos</span><Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} /><input type="search" placeholder="Buscar por descripción, categoría u origen" value={search} onChange={event => setSearch(event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-4 dark:border-slate-800 dark:bg-slate-900 dark:text-white" /></label>
          <div role="group" aria-label="Filtrar por tipo" className="flex flex-wrap gap-2">
            {([['all', 'Todos'], ['ingresos', 'Ingresos'], ['gastos', 'Gastos'], ['pendientes', 'Pendientes de Caja']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={typeFilter === value} onClick={() => { setTypeFilter(value); if (value !== 'pendientes') setStatusFilter('all'); }} className={cn('min-h-11 rounded-lg border px-3 py-2 text-sm font-semibold', typeFilter === value ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200')}>{label}</button>)}
          </div>
        </div>
        <details className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 font-semibold"><SlidersHorizontal size={17} /> Filtros avanzados <span className="text-sm font-normal text-slate-500">medio, categoría, estado, origen e importe</span></summary>
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 p-4 dark:border-slate-800 sm:grid-cols-2 xl:grid-cols-5">
            <label className="text-sm font-medium">Medio de pago<select aria-label="Filtrar por medio de pago" value={methodFilter} onChange={event => setMethodFilter(event.target.value as MethodFilter | '')} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white"><option value="">Todos los medios</option>{paymentMethods.map(method => <option key={method} value={method}>{method}</option>)}<option value="__other">Otros medios</option></select></label>
            <label className="text-sm font-medium">Categoría<select aria-label="Filtrar por categoría" value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white"><option value="">Todas las categorías</option>{categories.map(category => <option key={category.value} value={category.value}>{category.label}</option>)}</select></label>
            <label className="text-sm font-medium">Estado<select aria-label="Filtrar por estado" value={typeFilter === 'pendientes' ? 'Pendiente' : statusFilter} onChange={event => { setStatusFilter(event.target.value as 'all' | CashFlowEntry['status']); setTypeFilter('all'); }} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white"><option value="all">Todos los estados</option><option value="Pagado">Pagado</option><option value="Pendiente">Pendiente</option></select></label>
            <label className="text-sm font-medium">Origen<select aria-label="Filtrar por origen" value={originFilter} onChange={event => setOriginFilter(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white"><option value="">Todos los orígenes</option>{origins.map(origin => <option key={origin} value={origin}>{origin}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-2"><label className="text-sm font-medium">Importe desde<input aria-label="Importe mínimo" type="number" min="0" step="0.01" value={minimumAmount} onChange={event => setMinimumAmount(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></label><label className="text-sm font-medium">Hasta<input aria-label="Importe máximo" type="number" min="0" step="0.01" value={maximumAmount} onChange={event => setMaximumAmount(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></label></div>
            <div className="sm:col-span-2 xl:col-span-5"><button type="button" onClick={clearAdvancedFilters} className="inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/40"><X size={15} /> Limpiar filtros de búsqueda</button></div>
          </div>
        </details>
      </section>

      <section id="cash-flow-results" aria-labelledby="cash-flow-results-title" className="scroll-mt-6 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h3 id="cash-flow-results-title" className="font-semibold">Subtotal de resultados filtrados</h3><p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{filteredEntries.length} movimientos · {selectedPeriodLabel}</p></div>
          <p className="text-xs text-slate-500 dark:text-slate-400">Los pendientes figuran por separado del saldo pagado.</p>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 dark:border-slate-800 md:grid-cols-5">
          <div><dt className="text-xs text-slate-500 dark:text-slate-400">Ingresos pagados</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(filteredPaidIncome)}</dd></div>
          <div><dt className="text-xs text-slate-500 dark:text-slate-400">Gastos pagados</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(filteredPaidExpenses)}</dd></div>
          <div><dt className="text-xs text-slate-500 dark:text-slate-400">Diferencia pagada</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(filteredDifference)}</dd></div>
          <div><dt className="text-xs text-slate-500 dark:text-slate-400">Ingresos pendientes de Caja</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(filteredPendingIncome)}</dd></div>
          <div><dt className="text-xs text-slate-500 dark:text-slate-400">Gastos pendientes</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(filteredPendingExpenses)}</dd></div>
        </dl>
      </section>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 text-xs uppercase font-semibold">
              <tr>
                <th className="px-6 py-4">Fecha</th>
                <th className="px-6 py-4">Descripción</th>
                <th className="px-6 py-4">Categoría</th>
                <th className="px-6 py-4">Método</th>
                <th className="px-6 py-4">Monto</th>
                <th className="px-6 py-4">Estado</th>
                <th className="px-6 py-4">Origen</th>
                <th className="px-6 py-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {pagination.rows.map((e) => (
                <tr id={`cash-flow-movement-${e.id}`} key={e.id} className={cn('text-sm transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50', requestedMovementId === e.id && 'bg-indigo-50 outline outline-2 outline-indigo-400 dark:bg-indigo-950/30')}>
                  <td className="px-6 py-4 dark:text-slate-300 whitespace-nowrap">{formatDate(e.date)}</td>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                      <div className={cn(
                        "p-1.5 rounded-lg",
                        e.type === 'Ingreso' ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400" : "bg-rose-100 text-rose-600 dark:bg-rose-900/30 dark:text-rose-400"
                      )}>
                        {e.type === 'Ingreso' ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
                      </div>
                      <span className="font-bold text-slate-900 dark:text-white">{e.description}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 dark:text-slate-300">{e.category}</td>
                  <td className="px-6 py-4 dark:text-slate-300">{e.paymentMethod}</td>
                  <td className={cn(
                    "px-6 py-4 font-black",
                    e.type === 'Ingreso' ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                  )}>
                    {e.type === 'Ingreso' ? '+' : '-'}{formatCurrency(e.amount)}
                  </td>
                  <td className="px-6 py-4">
                    <button
                      type="button"
                      onClick={() => handleToggleStatus(e)}
                      disabled={isSaleManagedEntry(e)}
                      aria-label={`Estado ${e.status}. ${isSaleManagedEntry(e) ? 'Ver el origen en Ventas o Cuenta Corriente' : e.status === 'Pagado' ? 'Marcar pendiente' : 'Marcar pagado'}`}
                      title={isSaleManagedEntry(e)
                        ? 'Gestionado desde Ventas o Cuenta Corriente'
                        : e.status === 'Pagado'
                          ? 'Click para marcar como Pendiente'
                          : 'Click para marcar como Pagado'}
                      className={cn(
                        "min-h-11 min-w-11 px-3 py-1 rounded-full text-xs font-bold uppercase transition-opacity",
                        isSaleManagedEntry(e) ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:opacity-70",
                        e.status === 'Pagado' ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400" : "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                      )}
                    >
                      {e.status}
                    </button>
                  </td>
                  <td className="px-6 py-4">
                    <span className="text-[10px] bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 px-1.5 py-0.5 rounded uppercase font-bold">
                      {e.source}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-right">
                    {isSaleManagedEntry(e) ? (
                      <Link to={e.saleId ? `/ventas?sale=${encodeURIComponent(e.saleId)}` : '/ventas'} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 dark:text-indigo-300 dark:hover:bg-indigo-950/40">
                        Ver venta <ChevronRight size={15} />
                      </Link>
                    ) : (
                      <div className="flex items-center justify-end gap-2">
<button
                           type="button"
                           onClick={() => {
                             setEditingEntry(e);
                             setModalType(e.type);
                             setFormData(e);
                             setIsModalOpen(true);
                           }}
                           disabled={!canWrite}
                           aria-label={`Editar ${e.description}`}
                           title={!canWrite ? 'Sin permiso' : 'Editar'}
                           className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                         >
                          <Edit2 size={18} />
                        </button>
<button
                           type="button"
                           onClick={() => handleDelete(e.id)}
                           disabled={!canWrite}
                           aria-label={`Eliminar ${e.description}`}
                           title={!canWrite ? 'Sin permiso' : 'Eliminar'}
                           className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                         >
                          <Trash2 size={18} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {filteredEntries.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-slate-500 dark:text-slate-400">
                    {entries.length === 0
                      ? 'Todavía no hay movimientos de caja. Registrá un ingreso o gasto para empezar.'
                      : 'No hay movimientos que coincidan con los filtros aplicados.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <Pagination {...pagination} />
        </div>
      </div>

      <Modal
        isOpen={isPendingSalesOpen}
        onClose={() => setIsPendingSalesOpen(false)}
        title="Ventas por cobrar"
        className="max-w-3xl"
      >
        <div className="space-y-2">
          {pendingSaleDetails.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">No hay ventas pendientes de cobro.</p>
          ) : pendingSaleDetails.map(sale => (
            <div key={sale.id} className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <div className="min-w-0"><p className="truncate font-semibold text-slate-900 dark:text-white">{sale.productName}</p><p className="mt-1 truncate text-sm text-slate-500 dark:text-slate-400">{sale.client || 'Sin cliente'} · {formatDate(sale.date)}</p></div>
              <div className="shrink-0 text-right"><strong className="block tabular-nums">{formatCurrency(sale.pending)}</strong><Link to={`/ventas?sale=${encodeURIComponent(sale.id)}`} onClick={() => setIsPendingSalesOpen(false)} className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-indigo-700 dark:text-indigo-300">Ver venta <ChevronRight size={15} /></Link></div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        isOpen={isClosingHistoryOpen}
        onClose={() => setIsClosingHistoryOpen(false)}
        title="Historial de cierres"
        className="max-w-3xl"
      >
        <div className="space-y-3">
          {closings.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">Todavía no hay cierres registrados.</p>
          ) : closings.map(closing => (
            <article key={closing.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold text-slate-900 dark:text-white">{formatDate(closing.date)}</h3><p className="text-xs text-slate-500 dark:text-slate-400">{new Date(closing.createdAt).toLocaleString('es-AR')}</p></div><strong className={cn('tabular-nums', closing.difference < 0 ? 'text-rose-600 dark:text-rose-400' : closing.difference > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400')}>{closing.difference > 0 ? '+' : ''}{formatCurrency(closing.difference)}</strong></div>
              <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 text-sm dark:border-slate-800"><div><dt className="text-slate-500 dark:text-slate-400">Efectivo esperado</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(closing.expectedCash)}</dd></div><div><dt className="text-slate-500 dark:text-slate-400">Efectivo contado</dt><dd className="mt-1 font-semibold tabular-nums">{formatCurrency(closing.countedCash)}</dd></div></dl>
              {closing.notes && <p className="mt-3 border-t border-slate-100 pt-3 text-sm text-slate-600 dark:border-slate-800 dark:text-slate-300">{closing.notes}</p>}
            </article>
          ))}
        </div>
      </Modal>

      <Modal
        isOpen={isClosingOpen}
        onClose={() => { setIsClosingOpen(false); setCountedCash(''); setClosingNotes(''); }}
        title="Cierre de caja"
      >
        <form onSubmit={(event) => handleCashClosing(event, expectedCash)} className="space-y-5">
          <div className="rounded-xl bg-slate-50 p-4 dark:bg-slate-800">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Efectivo esperado</p>
            <p className="mt-1 text-3xl font-black text-slate-900 dark:text-white">{formatCurrency(expectedCash)}</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{latestClosing ? `Saldo contado en el cierre del ${formatDate(latestClosing.date)}, ajustado por movimientos posteriores.` : 'Calculado con ingresos y egresos cobrados en efectivo.'}</p>
          </div>
          <div>
            <label htmlFor="cash-closing-counted" className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Efectivo contado</label>
            <NumberField
              id="cash-closing-counted"
              autoFocus
              min="0"
              step="0.01"
              required
              aria-label="Efectivo contado"
              value={countedCash}
              onChange={(event) => setCountedCash(event.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label htmlFor="cash-closing-notes" className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Observación</label>
            <textarea
              id="cash-closing-notes"
              value={closingNotes}
              onChange={(event) => setClosingNotes(event.target.value)}
              rows={3}
              placeholder="Ej.: diferencia por cambio inicial"
              className="w-full resize-none rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <button disabled={saving} className="w-full rounded-xl bg-indigo-600 px-4 py-3 font-bold text-white transition-colors hover:bg-indigo-700 disabled:opacity-60">
            {saving ? 'Registrando...' : 'Confirmar cierre'}
          </button>
        </form>
      </Modal>

      {/* Add/Edit Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => { setIsModalOpen(false); resetForm(); }}
        title={editingEntry
          ? `Editar ${modalType}`
          : modalType === 'Ingreso' ? 'Agregar Ingreso Manual' : 'Registrar Gasto'}
      >
        <form onSubmit={handleSave} className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="cash-entry-date" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Fecha</label>
              <input 
                id="cash-entry-date"
                type="date"
                required
                value={formData.date}
                max={todayString()}
                onChange={(e) => setFormData(prev => ({ ...prev, date: e.target.value }))}
                className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
              />
            </div>

            <div>
              <label htmlFor="cash-entry-amount" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Monto</label>
              <div>
                <MoneyInput
                  id="cash-entry-amount"
                  required
                  min="0"
                  aria-label="Monto"
                  value={formData.amount}
                  onChange={(e) => setFormData(prev => ({ ...prev, amount: Number(e.target.value) }))}
                  className="w-full pr-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                />
              </div>
            </div>

            <div className="md:col-span-2">
              <label htmlFor="cash-entry-description" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Descripción</label>
              <input 
                id="cash-entry-description"
                type="text"
                required
                value={formData.description}
                onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                placeholder="Ej: Pago de alquiler, Venta de repuesto..."
              />
            </div>

            <div>
              <label htmlFor="cash-entry-category" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Categoría</label>
              <input 
                id="cash-entry-category"
                type="text"
                required
                value={formData.category}
                onChange={(e) => setFormData(prev => ({ ...prev, category: e.target.value }))}
                className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
                placeholder="Ej: Servicios, Varios..."
              />
            </div>

            <div>
              <label htmlFor="cash-entry-method" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Método de Pago</label>
              <select 
                id="cash-entry-method"
                value={formData.paymentMethod}
                onChange={(e) => setFormData(prev => ({ ...prev, paymentMethod: e.target.value as any }))}
                className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
              >
                <option value="Efectivo">Efectivo</option>
                <option value="Transferencia">Transferencia</option>
                <option value="Otro">Otro</option>
              </select>
            </div>

            <div>
              <label htmlFor="cash-entry-status" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Estado</label>
              <select 
                id="cash-entry-status"
                value={formData.status}
                onChange={(e) => setFormData(prev => ({ ...prev, status: e.target.value as any }))}
                className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none dark:text-white"
              >
                <option value="Pagado">Pagado</option>
                <option value="Pendiente">Pendiente</option>
              </select>
            </div>
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={() => { setIsModalOpen(false); resetForm(); }}
              className="flex-1 px-4 py-2.5 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 font-semibold rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className={cn(
                "flex-1 px-4 py-2.5 text-white font-semibold rounded-xl shadow-lg transition-all disabled:opacity-60 disabled:cursor-not-allowed",
                modalType === 'Ingreso' ? "bg-emerald-600 hover:bg-emerald-700 shadow-emerald-500/20" : "bg-rose-600 hover:bg-rose-700 shadow-rose-500/20"
              )}
            >
              {saving ? 'Guardando...' : editingEntry ? 'Guardar Cambios' : `Guardar ${modalType}`}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
