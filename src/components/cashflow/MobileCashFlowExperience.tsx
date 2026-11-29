import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, ChevronDown, ChevronRight, ClipboardCheck, Download, FileSpreadsheet, History, MoreHorizontal, Plus, Search, SlidersHorizontal, Wallet, X } from 'lucide-react';
import type { CashClosing, CashFlowEntry } from '../../types';
import { formatFinancialAmount } from '../../lib/financialSettlement';
import { isManagedCashEntry } from '../../lib/financialSettlement';
import { formatDate, todayString } from '../../lib/utils';
import { cn } from '../../lib/utils';
import BottomSheet from '../mobile/BottomSheet';
import MoneyInput from '../MoneyInput';

type ExpenseCategory = { value: string; label: string };
type PendingSaleDetail = { id: string; date: string; client?: string; productName: string; pending: number };
type PeriodPreset = 'today' | 'week' | 'month' | 'custom' | 'history';
type MethodFilter = CashFlowEntry['paymentMethod'] | '__other';

type MovementForm = {
  date: string;
  description: string;
  category: string;
  amount: number | string;
  paymentMethod: CashFlowEntry['paymentMethod'];
  status: CashFlowEntry['status'];
  notes: string;
};

interface MobileCashFlowExperienceProps {
  entries: CashFlowEntry[];
  filteredEntries: CashFlowEntry[];
  expenseCategories: ExpenseCategory[];
  categories: ExpenseCategory[];
  paymentMethods: CashFlowEntry['paymentMethod'][];
  origins: string[];
  pendingSales: number;
  pendingSaleDetails: PendingSaleDetail[];
  closings: CashClosing[];
  periodPreset: PeriodPreset;
  selectedPeriodLabel: string;
  customFrom: string;
  customTo: string;
  periodCollected: number;
  periodExpenses: number;
  periodDifference: number;
  pendingCashIncome: number;
  totalPendingIncome: number;
  totalPendingExpenses: number;
  filteredPaidIncome: number;
  filteredPaidExpenses: number;
  filteredDifference: number;
  filteredPendingIncome: number;
  filteredPendingExpenses: number;
  availableCash: number;
  availableBank: number;
  availableOther: number;
  expectedCash: number;
  latestClosing: CashClosing | null;
  canWrite: boolean;
  saving: boolean;
  exporting: 'excel' | 'pdf' | null;
  search: string;
  onSearchChange: (value: string) => void;
  typeFilter: string;
  onTypeFilterChange: (value: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (value: string) => void;
  methodFilter: MethodFilter | '';
  onMethodFilterChange: (value: MethodFilter | '') => void;
  statusFilter: 'all' | CashFlowEntry['status'];
  onStatusFilterChange: (value: 'all' | CashFlowEntry['status']) => void;
  originFilter: string;
  onOriginFilterChange: (value: string) => void;
  minimumAmount: string;
  onMinimumAmountChange: (value: string) => void;
  maximumAmount: string;
  onMaximumAmountChange: (value: string) => void;
  onClearFilters: () => void;
  onPeriodPresetChange: (value: PeriodPreset) => void;
  onCustomFromChange: (value: string) => void;
  onCustomToChange: (value: string) => void;
  onBalanceMethodClick: (method: MethodFilter) => void;
  onPendingCashClick: (type: 'ingresos' | 'gastos') => void;
  currencySymbol?: string;
  formData: Partial<CashFlowEntry>;
  onFormDataChange: (value: Partial<CashFlowEntry>) => void;
  modalType: 'Ingreso' | 'Gasto';
  onModalTypeChange: (value: 'Ingreso' | 'Gasto') => void;
  editingEntry: CashFlowEntry | null;
  onEditingEntryChange: (entry: CashFlowEntry | null) => void;
  countedCash: string;
  onCountedCashChange: (value: string) => void;
  closingNotes: string;
  onClosingNotesChange: (value: string) => void;
  onSave: (event: FormEvent) => void;
  onCloseCash: (event: FormEvent) => void;
  onToggleStatus: (entry: CashFlowEntry) => void;
  onDelete: (entry: CashFlowEntry) => void;
  onExport: (format: 'excel' | 'pdf') => void;
  openExpenseRequest?: boolean;
}

const PAGE_SIZE = 12;
const fieldClass = 'min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-muted)] px-4 py-3 text-base text-[var(--ink)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]';
const buttonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold text-[var(--ink)]';

function money(value: number, _symbol?: string) {
  return formatFinancialAmount(value);
}

function dayLabel(date: string) {
  const today = todayString();
  if (date === today) return 'Hoy';
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date === yesterday.toISOString().slice(0, 10)) return 'Ayer';
  return formatDate(date);
}

function SheetButton({ children, active, onClick, className }: { children: ReactNode; active?: boolean; onClick: () => void; className?: string }) {
  return <button type="button" aria-pressed={active} onClick={onClick} className={cn('min-h-11 rounded-xl border px-3 py-2 text-sm font-semibold', active ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]' : 'border-[var(--line)] bg-[var(--surface-muted)] text-[var(--ink-subtle)]', className)}>{children}</button>;
}

export default function MobileCashFlowExperience(props: MobileCashFlowExperienceProps) {
  const [sheet, setSheet] = useState<'movement' | 'closing' | 'detail' | 'delete' | 'closing-history' | 'pending-sales' | null>(null);
  const [selected, setSelected] = useState<CashFlowEntry | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [showExports, setShowExports] = useState(false);
  const [customCategory, setCustomCategory] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const isSale = Boolean(selected && isManagedCashEntry(selected));
  const displayed = props.filteredEntries.slice(0, visibleCount);
  const groups = useMemo(() => {
    const byDate = new Map<string, CashFlowEntry[]>();
    displayed.forEach(entry => byDate.set(entry.date, [...(byDate.get(entry.date) ?? []), entry]));
    return [...byDate].map(([date, rows]) => ({ date, rows, net: rows.reduce((sum, entry) => sum + (entry.type === 'Ingreso' ? entry.amount : -entry.amount), 0) }));
  }, [displayed]);

  const frequentCategories = useMemo(() => {
    const usage = new Map<string, number>();
    props.entries.filter(entry => entry.type === 'Gasto').forEach(entry => usage.set(entry.category, (usage.get(entry.category) ?? 0) + 1));
    return props.expenseCategories.slice().sort((a, b) => (usage.get(b.label) ?? 0) - (usage.get(a.label) ?? 0)).slice(0, 5);
  }, [props.entries, props.expenseCategories]);

  useEffect(() => {
    if (!sheet) return undefined;
    if (window.history.state?.cashFlowSheet !== sheet) window.history.pushState({ ...window.history.state, cashFlowSheet: sheet }, '', window.location.href);
    const handlePopState = (event: PopStateEvent) => {
      setSheet(event.state?.cashFlowSheet === 'detail' ? 'detail' : null);
      if (event.state?.cashFlowSheet !== 'detail') setSelected(null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [sheet]);

  useEffect(() => {
    if (sheet === 'movement') {
      const timer = window.setTimeout(() => amountRef.current?.focus(), 80);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [sheet]);

  useEffect(() => {
    if (props.openExpenseRequest) setSheet('movement');
  }, [props.openExpenseRequest]);

  const openMovement = (type: 'Ingreso' | 'Gasto', entry?: CashFlowEntry) => {
    props.onModalTypeChange(type);
    props.onEditingEntryChange(entry ?? null);
    props.onFormDataChange(entry ? { ...entry } : { date: todayString(), description: '', category: 'Otros', amount: 0, paymentMethod: 'Efectivo', status: 'Pagado', notes: '' });
    setCustomCategory(Boolean(entry && !props.expenseCategories.some(category => category.label === entry.category)));
    setSheet('movement');
  };

  const closeSheet = () => {
    if (window.history.state?.cashFlowSheet) window.history.back();
    setSheet(null);
  };
  const currentAmount = props.countedCash.trim() ? Number(props.countedCash.replace(',', '.')) : null;
  const difference = currentAmount === null ? null : currentAmount - props.expectedCash;

  return <div className="space-y-5 pb-24 text-[var(--ink)] lg:hidden" data-testid="mobile-cash-flow">
    <header className="flex items-start justify-between gap-3">
      <div><h1 className="text-2xl font-bold">Flujo de caja</h1><p className="mt-1 text-sm text-[var(--ink-subtle)]">Ingresos, gastos y pendientes</p></div>
      <div className="relative">
        <button type="button" aria-label="Más opciones" onClick={() => setShowExports(value => !value)} className="inline-flex size-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--surface)]"><MoreHorizontal /></button>
        {showExports && <div className="absolute right-0 z-20 mt-2 w-48 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1 shadow-xl">
          <button type="button" onClick={() => { setShowExports(false); setSheet('closing-history'); }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm"><History size={17} /> Historial de cierres</button>
          <button type="button" disabled={props.exporting !== null} onClick={() => { setShowExports(false); props.onExport('excel'); }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm disabled:opacity-50"><FileSpreadsheet size={17} /> Excel</button>
          <button type="button" disabled={props.exporting !== null} onClick={() => { setShowExports(false); props.onExport('pdf'); }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm disabled:opacity-50"><Download size={17} /> PDF</button>
        </div>}
      </div>
    </header>

    <section aria-label="Período de los movimientos" className="space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <label className="block text-sm font-semibold">Período<select value={props.periodPreset} onChange={event => props.onPeriodPresetChange(event.target.value as PeriodPreset)} className={`${fieldClass} mt-1`}>
        <option value="today">Hoy</option><option value="week">Esta semana</option><option value="month">Este mes</option><option value="custom">Personalizado</option><option value="history">Historial</option>
      </select></label>
      {props.periodPreset === 'custom' && <div className="grid grid-cols-2 gap-2"><label className="block text-sm font-semibold">Desde<input type="date" max={todayString()} value={props.customFrom} onChange={event => props.onCustomFromChange(event.target.value)} className={`${fieldClass} mt-1 px-2`} /></label><label className="block text-sm font-semibold">Hasta<input type="date" min={props.customFrom} max={todayString()} value={props.customTo} onChange={event => props.onCustomToChange(event.target.value)} className={`${fieldClass} mt-1 px-2`} /></label></div>}
      <p className="text-xs text-[var(--ink-subtle)]">Mostrando: <strong>{props.selectedPeriodLabel}</strong></p>
    </section>

    <section aria-label="Período de los movimientos" className="space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <label className="block text-sm font-semibold">Período<select value={props.periodPreset} onChange={event => props.onPeriodPresetChange(event.target.value as PeriodPreset)} className={`${fieldClass} mt-1`}>
        <option value="today">Hoy</option><option value="week">Esta semana</option><option value="month">Este mes</option><option value="custom">Personalizado</option><option value="history">Historial</option>
      </select></label>
      {props.periodPreset === 'custom' && <div className="grid grid-cols-2 gap-2"><label className="block text-sm font-semibold">Desde<input type="date" max={todayString()} value={props.customFrom} onChange={event => props.onCustomFromChange(event.target.value)} className={`${fieldClass} mt-1 px-2`} /></label><label className="block text-sm font-semibold">Hasta<input type="date" min={props.customFrom} max={todayString()} value={props.customTo} onChange={event => props.onCustomToChange(event.target.value)} className={`${fieldClass} mt-1 px-2`} /></label></div>}
      <p className="text-xs text-[var(--ink-subtle)]">Mostrando: <strong>{props.selectedPeriodLabel}</strong></p>
    </section>

    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 shadow-sm">
      <div className="flex items-center justify-between"><p className="text-sm font-semibold text-[var(--ink-subtle)]">Saldo registrado de caja</p><Wallet size={19} className="text-[var(--brand)]" /></div>
      <p className="mt-2 text-3xl font-black">{money(props.availableCash + props.availableBank + props.availableOther, props.currencySymbol)}</p>
      <p className="mt-1 text-xs text-[var(--ink-subtle)]">Saldo pagado acumulado al {formatDate(todayString())}.</p>
      <div className="mt-3 divide-y divide-[var(--line)] border-t border-[var(--line)] pt-2 text-sm">{([['Efectivo', props.availableCash, 'Efectivo' as MethodFilter], ['Transferencias', props.availableBank, 'Transferencia' as MethodFilter], ['Otros medios', props.availableOther, '__other' as MethodFilter]] as const).map(([label, amount, method]) => <button key={label} type="button" onClick={() => props.onBalanceMethodClick(method)} aria-label={`Ver movimientos de ${label}: ${money(amount, props.currencySymbol)}`} className="flex min-h-12 w-full items-center justify-between gap-2 rounded-lg px-2 text-left"><span className="text-[var(--ink-subtle)]">{label}</span><span className="flex items-center gap-1 font-bold tabular-nums">{money(amount, props.currencySymbol)} <ChevronRight size={15} /></span></button>)}</div>
    </section>

    <section aria-label={`Movimientos de ${props.selectedPeriodLabel}`} className="grid grid-cols-1 gap-3">
      <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4"><div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-subtle)]"><ArrowUpRight size={17} className="text-emerald-600" /> Entró en el período</div><p className="mt-2 text-xl font-bold tabular-nums">{money(props.periodCollected, props.currencySymbol)}</p></div>
      <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4"><div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-subtle)]"><ArrowDownRight size={17} className="text-rose-600" /> Salió en el período</div><p className="mt-2 text-xl font-bold tabular-nums">{money(props.periodExpenses, props.currencySymbol)}</p></div>
      <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4"><div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-subtle)]"><Wallet size={17} /> Diferencia</div><p className={cn('mt-2 text-xl font-bold tabular-nums', props.periodDifference < 0 && 'text-rose-700 dark:text-rose-300')}>{money(props.periodDifference, props.currencySymbol)}</p></div>
    </section>

    <section aria-label="Saldos pendientes" className="space-y-3">
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40">
        <div className="flex items-center justify-between gap-2"><h2 className="font-bold text-amber-900 dark:text-amber-200">Por cobrar</h2><strong className="tabular-nums text-amber-900 dark:text-amber-200">{money(props.totalPendingIncome, props.currencySymbol)}</strong></div>
        <button type="button" onClick={() => { setShowExports(false); setSheet('pending-sales'); }} className="mt-2 flex min-h-11 w-full items-center justify-between border-t border-amber-300/70 pt-2 text-left text-sm text-amber-900 dark:border-amber-800 dark:text-amber-200"><span>Ventas · {props.pendingSaleDetails.length}</span><span className="flex items-center gap-1 font-semibold">{money(props.pendingSales, props.currencySymbol)} <ChevronRight size={16} /></span></button>
        <button type="button" onClick={() => props.onPendingCashClick('ingresos')} className="flex min-h-11 w-full items-center justify-between border-t border-amber-300/70 pt-2 text-left text-sm text-amber-900 dark:border-amber-800 dark:text-amber-200"><span>Caja pendiente</span><span className="flex items-center gap-1 font-semibold">{money(props.pendingCashIncome, props.currencySymbol)} <ChevronRight size={16} /></span></button>
      </div>
      <button type="button" onClick={() => props.onPendingCashClick('gastos')} className="flex min-h-14 w-full items-center justify-between rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 text-left"><span><strong className="block">Por pagar</strong><span className="text-xs text-[var(--ink-subtle)]">Gastos pendientes de Caja · ver detalle</span></span><strong className="flex items-center gap-1 tabular-nums">{money(props.totalPendingExpenses, props.currencySymbol)} <ChevronRight size={16} /></strong></button>
    </section>

    <section className="grid grid-cols-3 gap-2">
      <button disabled={!props.canWrite} onClick={() => openMovement('Ingreso')} className="flex min-h-14 items-center justify-center gap-1 rounded-xl bg-emerald-600 px-2 text-sm font-bold text-white disabled:opacity-50"><Plus size={17} /> Ingreso</button>
      <button disabled={!props.canWrite} onClick={() => openMovement('Gasto')} className="flex min-h-14 items-center justify-center gap-1 rounded-xl bg-rose-600 px-2 text-sm font-bold text-white disabled:opacity-50"><Plus size={17} /> Gasto</button>
      <button disabled={!props.canWrite} onClick={() => { props.onCountedCashChange(''); props.onClosingNotesChange(''); setSheet('closing'); }} className="flex min-h-14 items-center justify-center gap-1 rounded-xl bg-[var(--brand)] px-2 text-sm font-bold text-white disabled:opacity-50"><ClipboardCheck size={17} /> Cerrar</button>
    </section>

    <section className="space-y-3">
      <label className="relative block"><Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-subtle)]" /><input aria-label="Buscar movimientos" value={props.search} onChange={event => props.onSearchChange(event.target.value)} placeholder="Buscar movimientos" className={`${fieldClass} pl-10`} /></label>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {([['all', 'Todos'], ['ingresos', 'Ingresos'], ['gastos', 'Gastos'], ['pendientes', `Pendientes ${props.entries.filter(entry => entry.status === 'Pendiente').length}`]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={props.typeFilter === value} onClick={() => props.onTypeFilterChange(value)} className={cn('min-h-10 shrink-0 rounded-full border px-4 text-sm font-semibold', props.typeFilter === value ? 'border-[var(--brand)] bg-[var(--brand)] text-white' : 'border-[var(--line)] bg-[var(--surface)] text-[var(--ink-subtle)]')}>{label}</button>)}
      </div>
      <details className="rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 text-sm font-semibold"><SlidersHorizontal size={16} /> Filtros avanzados</summary>
        <div className="space-y-3 border-t border-[var(--line)] p-3">
          <label className="block text-sm font-semibold">Medio de pago<select aria-label="Filtrar por medio de pago" value={props.methodFilter} onChange={event => props.onMethodFilterChange(event.target.value as MethodFilter | '')} className={`${fieldClass} mt-1`}><option value="">Todos los medios</option>{props.paymentMethods.map(method => <option key={method} value={method}>{method}</option>)}<option value="__other">Otros medios</option></select></label>
          <label className="block text-sm font-semibold">Categoría<select aria-label="Filtrar por categoría" value={props.categoryFilter} onChange={event => props.onCategoryFilterChange(event.target.value)} className={`${fieldClass} mt-1`}><option value="">Todas las categorías</option>{props.categories.map(category => <option key={category.value} value={category.value}>{category.label}</option>)}</select></label>
          <label className="block text-sm font-semibold">Estado<select aria-label="Filtrar por estado" value={props.typeFilter === 'pendientes' ? 'Pendiente' : props.statusFilter} onChange={event => props.onStatusFilterChange(event.target.value as 'all' | CashFlowEntry['status'])} className={`${fieldClass} mt-1`}><option value="all">Todos los estados</option><option value="Pagado">Pagado</option><option value="Pendiente">Pendiente</option></select></label>
          <label className="block text-sm font-semibold">Origen<select aria-label="Filtrar por origen" value={props.originFilter} onChange={event => props.onOriginFilterChange(event.target.value)} className={`${fieldClass} mt-1`}><option value="">Todos los orígenes</option>{props.origins.map(origin => <option key={origin} value={origin}>{origin}</option>)}</select></label>
          <div className="grid grid-cols-2 gap-2"><label className="block text-sm font-semibold">Importe desde<input aria-label="Importe mínimo" type="number" min="0" step="0.01" value={props.minimumAmount} onChange={event => props.onMinimumAmountChange(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="block text-sm font-semibold">Hasta<input aria-label="Importe máximo" type="number" min="0" step="0.01" value={props.maximumAmount} onChange={event => props.onMaximumAmountChange(event.target.value)} className={`${fieldClass} mt-1`} /></label></div>
          <button type="button" onClick={props.onClearFilters} className="inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-[var(--brand)]"><X size={15} /> Limpiar filtros</button>
        </div>
      </details>
    </section>

    <section id="cash-flow-results" aria-label="Subtotal de resultados filtrados" className="scroll-mt-6 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <h2 className="font-bold">Subtotal de resultados filtrados</h2><p className="mt-1 text-xs text-[var(--ink-subtle)]">{props.filteredEntries.length} movimientos · {props.selectedPeriodLabel}</p>
      <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-[var(--line)] pt-3 text-sm">
        <div><dt className="text-xs text-[var(--ink-subtle)]">Ingresos pagados</dt><dd className="mt-1 font-bold tabular-nums">{money(props.filteredPaidIncome, props.currencySymbol)}</dd></div>
        <div><dt className="text-xs text-[var(--ink-subtle)]">Gastos pagados</dt><dd className="mt-1 font-bold tabular-nums">{money(props.filteredPaidExpenses, props.currencySymbol)}</dd></div>
        <div><dt className="text-xs text-[var(--ink-subtle)]">Diferencia pagada</dt><dd className="mt-1 font-bold tabular-nums">{money(props.filteredDifference, props.currencySymbol)}</dd></div>
        <div><dt className="text-xs text-[var(--ink-subtle)]">Ingresos pendientes de Caja</dt><dd className="mt-1 font-bold tabular-nums">{money(props.filteredPendingIncome, props.currencySymbol)}</dd></div>
        <div><dt className="text-xs text-[var(--ink-subtle)]">Gastos pendientes</dt><dd className="mt-1 font-bold tabular-nums">{money(props.filteredPendingExpenses, props.currencySymbol)}</dd></div>
      </dl>
    </section>

    <section aria-label="Movimientos por día" className="space-y-5">
      {groups.map(group => <div key={group.date}>
        <div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-bold text-[var(--ink-subtle)]">{dayLabel(group.date)}</h2><span className={cn('text-sm font-semibold', group.net >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300')}>Neto {money(group.net, props.currencySymbol)}</span></div>
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">{group.rows.map((entry, index) => <button key={entry.id} type="button" onClick={() => { setSelected(entry); setSheet('detail'); }} className={cn('flex min-h-[68px] w-full items-center gap-3 px-4 py-3 text-left', index > 0 && 'border-t border-[var(--line)]')}>
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', entry.type === 'Ingreso' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300')}>{entry.type === 'Ingreso' ? <ArrowUpRight size={18} /> : <ArrowDownRight size={18} />}</span>
          <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{entry.description}</span><span className="mt-1 block truncate text-xs text-[var(--ink-subtle)]">{entry.category} · {entry.paymentMethod} · {entry.status}</span></span>
          <span className={cn('whitespace-nowrap text-sm font-bold', entry.type === 'Ingreso' ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300')}>{entry.type === 'Ingreso' ? '+' : '−'}{money(entry.amount, props.currencySymbol)}</span><ChevronRight size={16} className="shrink-0 text-[var(--ink-subtle)]" />
        </button>)}</div>
      </div>)}
      {props.filteredEntries.length === 0 && <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--ink-subtle)]">{props.entries.length ? 'No hay movimientos que coincidan con la búsqueda.' : 'Todavía no hay movimientos de caja.'}</div>}
      {props.filteredEntries.length > visibleCount && <button type="button" onClick={() => setVisibleCount(count => count + PAGE_SIZE)} className={`${buttonClass} w-full`}>Ver más <ChevronDown size={17} /></button>}
    </section>

    {sheet === 'movement' && <BottomSheet title={props.editingEntry ? `Editar ${props.modalType.toLowerCase()}` : 'Nuevo movimiento'} closeLabel="Cerrar movimiento" onClose={() => { closeSheet(); props.onEditingEntryChange(null); }}>
      <form onSubmit={(event) => { props.onSave(event); closeSheet(); }} className="space-y-4 pb-3">
        <div className="grid grid-cols-2 gap-2"><SheetButton active={props.modalType === 'Ingreso'} onClick={() => props.onModalTypeChange('Ingreso')}>Ingreso</SheetButton><SheetButton active={props.modalType === 'Gasto'} onClick={() => props.onModalTypeChange('Gasto')}>Gasto</SheetButton></div>
        <label className="block text-sm font-semibold">Monto<MoneyInput ref={amountRef} required min="0" aria-label={`Monto del ${props.modalType.toLowerCase()}`} value={props.formData.amount ?? ''} onChange={event => props.onFormDataChange({ ...props.formData, amount: Number(event.target.value) })} className="mt-1 min-h-16 text-2xl font-bold" /></label>
        <label className="block text-sm font-semibold">Descripción<input required value={props.formData.description ?? ''} onChange={event => props.onFormDataChange({ ...props.formData, description: event.target.value })} placeholder={props.modalType === 'Gasto' ? 'Ej.: Pago de luz' : 'Ej.: Venta o aporte'} className={`${fieldClass} mt-1`} /></label>
        <fieldset><legend className="mb-2 text-sm font-semibold">Categoría</legend><div className="flex flex-wrap gap-2">{(props.modalType === 'Gasto' ? frequentCategories : [{ value: 'Otros', label: 'Otros' }]).map(category => <SheetButton key={category.value} active={!customCategory && props.formData.category === category.label} onClick={() => { setCustomCategory(false); props.onFormDataChange({ ...props.formData, category: category.label }); }}>{category.label}</SheetButton>)}<SheetButton active={customCategory} onClick={() => setCustomCategory(true)}>+ Otra</SheetButton></div>{customCategory && <input required aria-label="Otra categoría" value={props.formData.category ?? ''} onChange={event => props.onFormDataChange({ ...props.formData, category: event.target.value })} placeholder="Escribí la categoría" className={`${fieldClass} mt-2`} />}</fieldset>
        <fieldset><legend className="mb-2 text-sm font-semibold">Método de pago</legend><div className="grid grid-cols-3 gap-2">{(['Efectivo', 'Transferencia', 'Otro'] as const).map(method => <SheetButton key={method} active={props.formData.paymentMethod === method} onClick={() => props.onFormDataChange({ ...props.formData, paymentMethod: method })}>{method}</SheetButton>)}</div></fieldset>
        <div className="grid grid-cols-2 gap-3"><fieldset><legend className="mb-2 text-sm font-semibold">Estado</legend><div className="grid grid-cols-2 gap-1">{(['Pagado', 'Pendiente'] as const).map(status => <SheetButton key={status} active={props.formData.status === status} onClick={() => props.onFormDataChange({ ...props.formData, status })} className="px-2">{status}</SheetButton>)}</div></fieldset><label className="block text-sm font-semibold">Fecha<input aria-label="Fecha" type="date" max={todayString()} value={props.formData.date ?? todayString()} onChange={event => props.onFormDataChange({ ...props.formData, date: event.target.value })} className={`${fieldClass} mt-1 px-2`} /></label></div>
        <label className="block text-sm font-semibold">Nota (opcional)<textarea rows={2} value={props.formData.notes ?? ''} onChange={event => props.onFormDataChange({ ...props.formData, notes: event.target.value })} className={`${fieldClass} mt-1 resize-none`} /></label>
        <div className="sticky bottom-0 bg-[var(--surface)] pt-2"><button disabled={props.saving || !props.canWrite} className="min-h-12 w-full rounded-xl bg-[var(--brand)] px-4 font-bold text-white disabled:opacity-50">{props.saving ? 'Guardando…' : `Guardar ${props.modalType.toLowerCase()}`}</button></div>
      </form>
    </BottomSheet>}

    {sheet === 'closing' && <BottomSheet title="Cerrar caja" closeLabel="Cerrar cierre de caja" onClose={closeSheet}>
      <form onSubmit={(event) => { props.onCloseCash(event); closeSheet(); }} className="space-y-4 pb-3">
        <div className="rounded-2xl bg-[var(--surface-muted)] p-4"><p className="text-sm font-semibold text-[var(--ink-subtle)]">Efectivo esperado</p><p className="mt-1 text-2xl font-black">{money(props.expectedCash, props.currencySymbol)}</p>{props.latestClosing && <p className="mt-1 text-xs text-[var(--ink-subtle)]">Desde el cierre del {formatDate(props.latestClosing.date)}</p>}<div className="mt-3 flex justify-between border-t border-[var(--line)] pt-3 text-sm"><span>Entró en efectivo</span><span>{money(props.entries.filter(row => row.type === 'Ingreso' && row.status === 'Pagado' && row.paymentMethod === 'Efectivo').reduce((total, row) => total + row.amount, 0), props.currencySymbol)}</span></div><div className="mt-2 flex justify-between text-sm"><span>Salió en efectivo</span><span>{money(props.entries.filter(row => row.type === 'Gasto' && row.status === 'Pagado' && row.paymentMethod === 'Efectivo').reduce((total, row) => total + row.amount, 0), props.currencySymbol)}</span></div></div>
        <label className="block text-sm font-semibold">Efectivo contado<MoneyInput required min="0" aria-label="Efectivo contado" value={props.countedCash} onDraftChange={props.onCountedCashChange} onChange={event => props.onCountedCashChange(event.target.value)} className="mt-1" /></label>
        <p aria-live="polite" className={cn('rounded-xl px-4 py-3 text-sm font-bold', difference === null || difference === 0 ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200')}>{difference === null ? 'Ingresá el efectivo contado' : difference === 0 ? 'Coincide' : difference < 0 ? `Faltan ${money(Math.abs(difference), props.currencySymbol)}` : `Sobran ${money(difference, props.currencySymbol)}`}</p>
        <label className="block text-sm font-semibold">Observación<textarea rows={2} value={props.closingNotes} onChange={event => props.onClosingNotesChange(event.target.value)} className={`${fieldClass} mt-1 resize-none`} /></label>
        <button disabled={props.saving || !props.canWrite} className="min-h-12 w-full rounded-xl bg-[var(--brand)] px-4 font-bold text-white disabled:opacity-50">{props.saving ? 'Registrando…' : 'Confirmar cierre'}</button>
      </form>
    </BottomSheet>}

    {sheet === 'detail' && selected && <BottomSheet title="Detalle del movimiento" closeLabel="Cerrar detalle" onClose={() => { closeSheet(); setSelected(null); }}>
      <div className="space-y-4 pb-3"><div className="rounded-2xl bg-[var(--surface-muted)] p-5 text-center"><p className={cn('text-3xl font-black', selected.type === 'Ingreso' ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300')}>{selected.type === 'Ingreso' ? '+' : '−'}{money(selected.amount, props.currencySymbol)}</p><p className="mt-2 font-semibold">{selected.description}</p></div>
        <dl className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] px-4"><DetailRow label="Fecha" value={formatDate(selected.date)} /><DetailRow label="Categoría" value={selected.category} /><DetailRow label="Método" value={selected.paymentMethod} /><DetailRow label="Estado" value={selected.status} />{selected.notes && <DetailRow label="Nota" value={selected.notes} />}</dl>
        {isSale ? <><p className="text-sm text-[var(--ink-subtle)]">Este movimiento se administra desde Ventas o Cuenta corriente.</p><Link to={selected.saleId ? `/ventas?sale=${encodeURIComponent(selected.saleId)}` : '/ventas'} className={`${buttonClass} w-full bg-[var(--brand)] text-white`}>Ver venta <ChevronRight size={17} /></Link></> : <div className="grid grid-cols-2 gap-2"><button type="button" disabled={!props.canWrite} onClick={() => openMovement(selected.type, selected)} className={`${buttonClass} disabled:opacity-50`}>Editar</button><button type="button" disabled={!props.canWrite} onClick={() => { props.onToggleStatus(selected); closeSheet(); setSelected(null); }} className={`${buttonClass} disabled:opacity-50`}>{selected.status === 'Pagado' ? 'Marcar pendiente' : 'Marcar pagado'}</button><button type="button" disabled={!props.canWrite} onClick={() => setSheet('delete')} className="col-span-2 min-h-11 rounded-xl border border-rose-300 px-4 font-semibold text-rose-700 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300">Eliminar</button></div>}
      </div>
    </BottomSheet>}

    {sheet === 'pending-sales' && <BottomSheet title="Ventas por cobrar" closeLabel="Cerrar ventas por cobrar" onClose={closeSheet}>
      <div className="space-y-2 pb-3">{props.pendingSaleDetails.length === 0 ? <p className="py-8 text-center text-sm text-[var(--ink-subtle)]">No hay ventas pendientes de cobro.</p> : props.pendingSaleDetails.map(sale => <div key={sale.id} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] p-3"><div className="min-w-0"><p className="truncate font-semibold">{sale.productName}</p><p className="mt-1 truncate text-xs text-[var(--ink-subtle)]">{sale.client || 'Sin cliente'} · {formatDate(sale.date)}</p></div><div className="shrink-0 text-right"><strong className="block tabular-nums">{money(sale.pending, props.currencySymbol)}</strong><Link to={`/ventas?sale=${encodeURIComponent(sale.id)}`} className="text-sm font-semibold text-[var(--brand)]">Ver venta</Link></div></div>)}</div>
    </BottomSheet>}

    {sheet === 'closing-history' && <BottomSheet title="Historial de cierres" closeLabel="Cerrar historial de cierres" onClose={closeSheet}>
      <div className="space-y-3 pb-3">{props.closings.length === 0 ? <p className="py-8 text-center text-sm text-[var(--ink-subtle)]">Todavía no hay cierres registrados.</p> : props.closings.map(closing => <article key={closing.id} className="rounded-xl border border-[var(--line)] p-4"><div className="flex items-start justify-between gap-3"><h3 className="font-semibold">{formatDate(closing.date)}</h3><strong className={cn('tabular-nums', closing.difference < 0 ? 'text-rose-700 dark:text-rose-300' : closing.difference > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300')}>{closing.difference > 0 ? '+' : ''}{money(closing.difference, props.currencySymbol)}</strong></div><dl className="mt-2 grid grid-cols-2 gap-2 text-sm"><DetailRow label="Esperado" value={money(closing.expectedCash, props.currencySymbol)} /><DetailRow label="Contado" value={money(closing.countedCash, props.currencySymbol)} /></dl>{closing.notes && <p className="mt-2 border-t border-[var(--line)] pt-2 text-sm text-[var(--ink-subtle)]">{closing.notes}</p>}</article>)}</div>
    </BottomSheet>}

    {sheet === 'delete' && selected && <BottomSheet title="Eliminar movimiento" role="alertdialog" closeLabel="Cancelar eliminación" onClose={() => window.history.back()}>
      <div className="space-y-4 pb-3"><p className="text-sm text-[var(--ink-subtle)]">¿Querés eliminar “{selected.description}”? Esta acción no se puede deshacer.</p><div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => window.history.back()} className={buttonClass}>Cancelar</button><button type="button" onClick={() => { props.onDelete(selected); window.history.go(-2); setSheet(null); setSelected(null); }} className="min-h-11 rounded-xl bg-rose-600 px-4 font-bold text-white">Eliminar</button></div></div>
    </BottomSheet>}
  </div>;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return <div className="flex min-h-12 items-center justify-between gap-4 text-sm"><dt className="text-[var(--ink-subtle)]">{label}</dt><dd className="text-right font-semibold">{value}</dd></div>;
}
