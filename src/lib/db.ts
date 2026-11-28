import { supabase } from './supabase';
import { QUERY_CACHE_TTL_MS } from './constants';
import { retryRead } from './readRecovery';
import { uuid } from './utils';
import type { SalesReportData } from '../types';

// ─── Table name mapping (Firestore collection → Supabase table) ───────────────
const TABLE_MAP: Record<string, string> = {
  users:          'profiles',
  catalog_configs: 'catalog_config',
};

function tableName(col: string): string {
  return TABLE_MAP[col] ?? col;
}

interface CacheEntry {
  expiresAt: number;
  hasValue: boolean;
  promise?: Promise<unknown>;
  value?: unknown;
}

const queryCache = new Map<string, CacheEntry>();
const MAX_CACHED_QUERIES = 128;
const COLLECTION_PAGE_SIZE = 1_000;
const OFFLINE_QUEUE_KEY = 'rivastock:offline-mutations';
const OFFLINE_QUEUE_EVENT = 'rivastock:offline-queue-changed';
let databaseActor: string | null = null;
const syncJobs = new Map<string, Promise<void>>();

export function setDatabaseActor(actor: string | null): void {
  if (databaseActor === actor) return;
  databaseActor = actor;
  clearDbCache();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OFFLINE_QUEUE_EVENT));
}

type OfflineMutation = {
  queueId: string;
  operation: 'create' | 'update' | 'delete';
  collectionName: string;
  id?: string;
  row?: Record<string, unknown>;
};

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function readOfflineQueue(actor = databaseActor): OfflineMutation[] {
  if (!actor || typeof localStorage === 'undefined') return [];
  // Legacy, unscoped queues cannot be safely attributed to the current user.
  // Keep them untouched for manual recovery; never replay them under a new login.
  try {
    const parsed = JSON.parse(localStorage.getItem(`${OFFLINE_QUEUE_KEY}:${actor}`) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(item => item && typeof item.queueId === 'string'
      && typeof item.collectionName === 'string' && ['create', 'update', 'delete'].includes(item.operation));
  }
  catch { return []; }
}

function writeOfflineQueue(queue: OfflineMutation[], actor = databaseActor): void {
  if (!actor || typeof localStorage === 'undefined') throw new Error('No se pudo verificar la sesión para guardar cambios sin conexión.');
  localStorage.setItem(`${OFFLINE_QUEUE_KEY}:${actor}`, JSON.stringify(queue));
  window.dispatchEvent(new Event(OFFLINE_QUEUE_EVENT));
}

export function getOfflineQueueSize(): number { return readOfflineQueue().length; }

export function subscribeToOfflineQueue(listener: () => void): () => void {
  window.addEventListener(OFFLINE_QUEUE_EVENT, listener);
  return () => window.removeEventListener(OFFLINE_QUEUE_EVENT, listener);
}

const ATTRIBUTED_SALE_TABLES = [
  'sale_items',
  'sale_item_allocations',
  'stock_movements',
  'cash_flow_allocations',
  'attributed_sale_commands',
];

const RPC_INVALIDATIONS: Record<string, string[]> = {
  register_attributed_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  register_attributed_sale_with_shipping: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  edit_attributed_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  edit_attributed_sale_with_shipping: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  refund_attributed_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  convert_quote_to_sale: ['quotes', 'sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  convert_quote_to_sale_with_shipping: ['quotes', 'sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  delete_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  edit_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  edit_sale_with_shipping: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  edit_pos_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  edit_pos_sale_with_shipping: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  intake_stock: ['products', 'stock_intakes', 'inventory_holdings'],
  reconcile_customer_balance: ['customers', 'customer_transactions', 'sales', 'cash_flow'],
  register_customer_payment: ['customers', 'customer_transactions', 'sales', 'cash_flow', 'cash_flow_allocations'],
  register_customer_payment_v2: ['customers', 'customer_transactions', 'sales', 'cash_flow', 'cash_flow_allocations'],
  register_customer_adjustment: ['customers', 'customer_transactions'],
  register_pos_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  register_pos_sale_with_shipping: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  convert_catalog_order_to_sale: ['orders', 'sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  register_sale: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  register_sale_with_shipping: ['sales', 'cash_flow', 'products', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  toggle_sale_status: ['sales', 'cash_flow', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  toggle_attributed_sale_status: ['sales', 'cash_flow', 'customers', 'inventory_holdings', ...ATTRIBUTED_SALE_TABLES],
  register_supplier:    ['suppliers'],
  update_supplier:      ['suppliers'],
  update_supplier_purchase_conditions: ['suppliers'],
  delete_supplier:      ['suppliers'],
  toggle_supplier_active: ['suppliers'],
  create_inventory_owner: ['inventory_owners'],
  rename_inventory_owner: ['inventory_owners'],
  archive_inventory_owner: ['inventory_owners', 'inventory_holdings', 'products'],
  reorder_inventory_owners: ['inventory_owners'],
  set_inventory_holdings_enabled: [
    'inventory_operation_settings',
    'inventory_holdings',
    'products',
    'sales',
    ...ATTRIBUTED_SALE_TABLES,
  ],
  mutate_inventory_holding_stock: ['inventory_holdings', 'inventory_stock_commands', 'products'],
  adjust_product_stock: ['inventory_holdings', 'inventory_stock_commands', 'products'],
  transfer_inventory_holding_stock: ['inventory_holdings', 'inventory_stock_commands', 'products'],
  save_product_with_holdings: ['products', 'inventory_holdings', 'inventory_stock_commands'],
  receive_inventory_holding_stock: ['products', 'inventory_holdings', 'inventory_stock_commands', 'stock_intakes'],
};

// Report cache uses a different keyspace (date-range based) — we tag it
// separately so invalidateDbCache('sales') also evicts all report entries.
const REPORT_CACHE_PREFIX = 'salesReport';

function shallowClone<T>(value: T): T {
  if (Array.isArray(value)) return value.slice() as unknown as T;
  if (value && typeof value === 'object') return { ...(value as object) } as T;
  return value;
}

function cacheKey(operation: string, collectionName: string, params: unknown): string {
  return `${operation}:${tableName(collectionName)}:${JSON.stringify(params)}`;
}

export function clearDbCache(): void {
  queryCache.clear();
}

export function invalidateDbCache(...collectionNames: string[]): void {
  const tables = new Set(collectionNames.map(tableName));
  for (const key of queryCache.keys()) {
    const [namespace, table] = key.split(':', 3);
    if (namespace === REPORT_CACHE_PREFIX) {
      // Reports depend on sales + cash_flow + products; evict on any of those.
      if (tables.has('sales') || tables.has('cash_flow') || tables.has('products')) {
        queryCache.delete(key);
      }
      continue;
    }
    if (tables.has(table)) {
      queryCache.delete(key);
    }
  }
}

const PENDING_PROMISE_TIMEOUT_MS = 60_000;

function timeoutPromise<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(
        `La base de datos tardó más de ${Math.round(ms / 1000)}s en responder. ` +
        `Volvé a intentar cuando se restablezca la conexión (${label}).`
      ));
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err)   => { clearTimeout(timer); reject(err); },
    );
  });
}

function reserveCacheSlot(now: number): void {
  for (const [cachedKey, entry] of queryCache) {
    if (!entry.promise && entry.expiresAt <= now) queryCache.delete(cachedKey);
  }
  for (const [cachedKey, entry] of queryCache) {
    if (queryCache.size < MAX_CACHED_QUERIES) break;
    if (!entry.promise) queryCache.delete(cachedKey);
  }
}

async function readWithCache<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const existing = queryCache.get(key);

  if (existing?.hasValue && existing.expiresAt > now) {
    return shallowClone(existing.value as T);
  }

  if (existing?.promise) {
    try {
      const data = await timeoutPromise(existing.promise as Promise<T>, PENDING_PROMISE_TIMEOUT_MS, key);
      return shallowClone(data);
    } catch (err) {
      if (queryCache.get(key) === existing) queryCache.delete(key);
      throw err;
    }
  }

  // Evict completed entries only: pending readers must still share one request.
  reserveCacheSlot(now);
  const pending = timeoutPromise(retryRead(loader), PENDING_PROMISE_TIMEOUT_MS, key);
  const entry: CacheEntry = {
    expiresAt: now + QUERY_CACHE_TTL_MS,
    hasValue: false,
    promise: pending,
  };
  queryCache.set(key, entry);

  try {
    const value = await pending;
    // An invalidated/in-flight query must never overwrite a newer read or
    // repopulate cache after logout. Callers still receive their own result.
    if (queryCache.get(key) === entry) {
      queryCache.delete(key);
      reserveCacheSlot(Date.now());
      queryCache.set(key, {
        expiresAt: Date.now() + QUERY_CACHE_TTL_MS,
        hasValue: true,
        value,
      });
    }
    return shallowClone(value);
  } catch (error) {
    if (queryCache.get(key) === entry) queryCache.delete(key);
    throw error;
  }
}

// ─── camelCase ↔ snake_case helpers ──────────────────────────────────────────

// `email_contact` is intentionally snake_case in the application model. Audit
// events and the rest of the domain model, however, use camelCase timestamps.
const IDENTITY_FIELDS = new Set(['email_contact']);

function toSnake(s: string): string {
  return s.replace(/([A-Z])/g, m => '_' + m.toLowerCase());
}

function toCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

// TypeScript → DB column name
function colToDb(key: string, isProfile: boolean): string {
  if (key === 'ownerUid') return 'user_id';
  if (key === 'uid' && isProfile) return 'id';
  if (IDENTITY_FIELDS.has(key)) return key;
  return toSnake(key);
}

// DB column → TypeScript key
function colFromDb(key: string, isProfile: boolean): string {
  if (key === 'user_id') return 'ownerUid';
  if (key === 'id' && isProfile) return 'uid';
  if (IDENTITY_FIELDS.has(key)) return key;
  return toCamel(key);
}

/** Convert a TS camelCase object to a DB snake_case row */
export function toDb(obj: Record<string, unknown>, isProfile = false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[colToDb(k, isProfile)] = v;
  }
  return out;
}

function enqueueOfflineMutation(mutation: Omit<OfflineMutation, 'queueId'>): void {
  writeOfflineQueue([...readOfflineQueue(), { ...mutation, queueId: uuid() }]);
}

/** Convert a DB snake_case row to a TS camelCase object */
export function fromDb<T>(row: Record<string, unknown>, isProfile = false): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[colFromDb(k, isProfile)] = v;
  }
  return out as T;
}

function reportRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function reportText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value == null ? fallback : String(value);
}

function reportNumber(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** Normalize the RPC payload for both current and legacy snake_case keys. */
export function normalizeSalesReport(data: unknown): SalesReportData {
  const raw = reportRecord(data);
  const kpis = reportRecord(raw.kpis);
  const range = reportRecord(raw.range);

  return {
    kpis: {
      totalSales: reportNumber(kpis.totalSales ?? kpis.total_sales),
      transactionCount: reportNumber(kpis.transactionCount ?? kpis.transaction_count),
      paidCount: reportNumber(kpis.paidCount ?? kpis.paid_count),
      pendingCount: reportNumber(kpis.pendingCount ?? kpis.pending_count),
      averageTicket: reportNumber(kpis.averageTicket ?? kpis.average_ticket),
      pendingAmount: reportNumber(kpis.pendingAmount ?? kpis.pending_amount),
      collectedAmount: reportNumber(kpis.collectedAmount ?? kpis.collected_amount),
      collectedToDate: reportNumber(kpis.collectedToDate ?? kpis.collected_to_date),
      unitsSold: reportNumber(kpis.unitsSold ?? kpis.units_sold),
      costOfGoodsSold: reportNumber(kpis.costOfGoodsSold ?? kpis.cost_of_goods_sold),
      grossProfit: reportNumber(kpis.grossProfit ?? kpis.gross_profit),
      costAvailableCount: reportNumber(kpis.costAvailableCount ?? kpis.cost_available_count),
      costMissingCount: reportNumber(kpis.costMissingCount ?? kpis.cost_missing_count),
      expenseTotal: reportNumber(kpis.expenseTotal ?? kpis.expense_total),
      netProfit: reportNumber(kpis.netProfit ?? kpis.net_profit),
    },
    shippingCollected: reportNumber(raw.shippingCollected ?? raw.shipping_collected),
    daily: (Array.isArray(raw.daily) ? raw.daily : []).map((point) => {
      const row = reportRecord(point);
      return {
        date: reportText(row.date),
        total: reportNumber(row.total),
        count: reportNumber(row.count ?? row.cnt),
      };
    }),
    byPayment: (Array.isArray(raw.byPayment ?? raw.by_payment) ? (raw.byPayment ?? raw.by_payment) as unknown[] : []).map((payment) => {
      const row = reportRecord(payment);
      return {
        paymentMethod: reportText(row.paymentMethod ?? row.payment_method, 'Sin especificar') as SalesReportData['byPayment'][number]['paymentMethod'],
        total: reportNumber(row.total),
        count: reportNumber(row.count ?? row.cnt),
      };
    }),
    topProducts: (Array.isArray(raw.topProducts ?? raw.top_products) ? (raw.topProducts ?? raw.top_products) as unknown[] : []).map((product) => {
      const row = reportRecord(product);
      return {
        productId: reportText(row.productId ?? row.product_id),
        productName: reportText(row.productName ?? row.product_name, 'Producto sin nombre'),
        quantity: reportNumber(row.quantity),
        revenue: reportNumber(row.revenue),
        grossProfit: row.grossProfit == null && row.gross_profit == null
          ? null
          : reportNumber(row.grossProfit ?? row.gross_profit),
        costAvailableCount: reportNumber(row.costAvailableCount ?? row.cost_available_count),
        costMissingCount: reportNumber(row.costMissingCount ?? row.cost_missing_count),
      };
    }),
    sales: (Array.isArray(raw.sales) ? raw.sales : []).map((sale) => {
      const row = reportRecord(sale);
      const id = reportText(row.id);
      return {
        id,
        ticketNumber: reportText(row.ticketNumber ?? row.ticket_number, id.slice(0, 8).toUpperCase()),
        date: reportText(row.date),
        productName: reportText(row.productName ?? row.product_name, 'Producto sin nombre'),
        quantity: reportNumber(row.quantity),
        subtotal: reportNumber(row.subtotal),
        discount: reportNumber(row.discount),
        adjustment: reportNumber(row.adjustment),
        shipping: reportNumber(row.shipping),
        total: reportNumber(row.total),
        collected: reportNumber(row.collected),
        pending: reportNumber(row.pending),
        paymentMethod: reportText(row.paymentMethod ?? row.payment_method, 'Sin especificar') as SalesReportData['sales'][number]['paymentMethod'],
        status: reportText(row.status) as SalesReportData['sales'][number]['status'],
        client: typeof row.client === 'string' ? row.client : null,
        source: typeof row.source === 'string' ? row.source as SalesReportData['sales'][number]['source'] : null,
      };
    }),
    products: (Array.isArray(raw.products) ? raw.products : []).map((product) => {
      const row = reportRecord(product);
      return {
        saleId: reportText(row.saleId ?? row.sale_id),
        ticketNumber: reportText(row.ticketNumber ?? row.ticket_number),
        date: reportText(row.date),
        productId: typeof (row.productId ?? row.product_id) === 'string' ? String(row.productId ?? row.product_id) : null,
        productName: reportText(row.productName ?? row.product_name, 'Producto sin nombre'),
        quantity: reportNumber(row.quantity),
        unitPrice: reportNumber(row.unitPrice ?? row.unit_price),
        subtotal: reportNumber(row.subtotal),
        discount: reportNumber(row.discount),
        adjustment: reportNumber(row.adjustment),
        total: reportNumber(row.total),
        cost: row.cost == null ? null : reportNumber(row.cost),
        grossProfit: row.grossProfit == null && row.gross_profit == null
          ? null
          : reportNumber(row.grossProfit ?? row.gross_profit),
        costAvailable: row.costAvailable === true || row.cost_available === true,
        categoryId: reportText(row.categoryId ?? row.category_id, 'uncategorized'),
        categoryName: reportText(row.categoryName ?? row.category_name, 'Sin categoría'),
        holders: (Array.isArray(row.holders) ? row.holders : []).map((holder) => {
          const owner = reportRecord(holder);
          return {
            id: reportText(owner.id),
            name: reportText(owner.name, 'Titular'),
          };
        }).filter((holder) => holder.id.length > 0),
      };
    }),
    receipts: (Array.isArray(raw.receipts) ? raw.receipts : []).map((receipt) => {
      const row = reportRecord(receipt);
      return {
        id: reportText(row.id),
        date: reportText(row.date),
        saleId: typeof (row.saleId ?? row.sale_id) === 'string' ? String(row.saleId ?? row.sale_id) : null,
        ticketNumber: typeof (row.ticketNumber ?? row.ticket_number) === 'string' ? String(row.ticketNumber ?? row.ticket_number) : null,
        paymentMethod: reportText(row.paymentMethod ?? row.payment_method, 'Sin especificar') as SalesReportData['receipts'][number]['paymentMethod'],
        amount: reportNumber(row.amount),
        description: reportText(row.description),
        legacyFallback: row.legacyFallback === true || row.legacy_fallback === true,
      };
    }),
    range: {
      from: reportText(range.from),
      to: reportText(range.to),
    },
  };
}
// ─── SupabaseDB — same public interface as old FirebaseDB ─────────────────────

class SupabaseDB {
  private isProfile(col: string): boolean {
    return tableName(col) === 'profiles';
  }

  /** Restock needs paid quantities in a recent window, not lifetime economics.
   * Keyset paging continues until empty even when PostgREST caps rows below
   * the requested batch size. The full matching window is never truncated.
   */
  async recentPaidSales<T>(ownerUid: string, fromDate: string, toDate: string): Promise<T[]> {
    const key = cacheKey('recentPaidSales', 'sales', { ownerUid, fromDate, toDate });
    return readWithCache(key, async () => {
      const rows: T[] = [];
      let cursor: string | undefined;
      for (;;) {
        let query = supabase.from('sales')
          .select('id,date,status,product_id,quantity,items')
          .eq('user_id', ownerUid).eq('status', 'Pagado')
          .gte('date', fromDate).lte('date', toDate)
          .order('id', { ascending: true }).limit(500);
        if (cursor) query = query.gt('id', cursor);
        const { data, error } = await query;
        if (error) throw new Error(`[db.recentPaidSales] ${error.message}`);
        if (!data?.length) return rows;
        rows.push(...data.map(row => fromDb<T>(row)));
        const nextCursor = String(data[data.length - 1].id);
        if (nextCursor === cursor) throw new Error('Recent sales pagination did not advance.');
        cursor = nextCursor;
      }
    });
  }

  /** Financial totals must never silently stop at the server's row limit. */
  async listAll<T>(collectionName: string, ownerUid: string, filters: { field: string; value: unknown }[] = [], columns = '*'): Promise<T[]> {
    const tbl = tableName(collectionName);
    const selectedColumns = columns.trim() || '*';
    if (selectedColumns !== '*' && !selectedColumns.split(',').some((column) => column.trim() === 'id')) {
      throw new Error(`db.listAll:${tbl} requires the id column for pagination.`);
    }
    const key = cacheKey('listAll', collectionName, { ownerUid, filters, columns: selectedColumns });
    return readWithCache(key, async () => {
      const rows: T[] = [];
      let cursor: string | undefined;
      for (;;) {
        let query = supabase.from(tbl).select(selectedColumns as '*').eq('user_id', ownerUid)
          .order('id', { ascending: true }).limit(500);
        for (const filter of filters) query = query.eq(colToDb(filter.field, false), filter.value as string);
        if (cursor) query = query.gt('id', cursor);
        const { data, error } = await query;
        if (error) throw new Error(`[db.listAll:${tbl}] ${error.message}`);
        if (!data?.length) break;
        rows.push(...data.map(row => fromDb<T>(row, false)));
        const next = String(data[data.length - 1].id);
        if (next === cursor) throw new Error(`Invalid pagination cursor: ${tbl}`);
        cursor = next;
        // Even a short page may be a lower server cap; continue until empty.
      }
      return rows;
    });
  }

  /** Read every row in stable pages while selecting only the fields a screen uses. */
  async listAllColumns<T>(
    collectionName: string,
    ownerUid: string,
    columns: string,
    filters: { field: string; value: unknown }[] = [],
  ): Promise<T[]> {
    const selectedColumns = columns.trim();
    if (!selectedColumns.split(',').some((column) => column.trim() === 'id')) {
      throw new Error(`db.listAllColumns:${tableName(collectionName)} requires the id column for pagination.`);
    }
    return this.listAll<T>(collectionName, ownerUid, filters, selectedColumns);
  }

  async list<T>(collectionName: string, ownerUid?: string): Promise<T[]> {
    const tbl = tableName(collectionName);
    const ip  = this.isProfile(collectionName);
    const key = cacheKey('list', collectionName, { ownerUid: ownerUid ?? null });

    return readWithCache(key, async () => {
      const rows: Record<string, unknown>[] = [];
      for (let offset = 0; ; offset += COLLECTION_PAGE_SIZE) {
        let query = supabase.from(tbl).select('*');
        if (ownerUid && !ip) {
          query = query.eq('user_id', ownerUid);
        }
        const { data, error } = await query
          .order('id', { ascending: true })
          .range(offset, offset + COLLECTION_PAGE_SIZE - 1);
        if (error) throw new Error(`[db.list:${tbl}] ${error.message}`);
        const page = (data ?? []) as unknown as Record<string, unknown>[];
        rows.push(...page);
        if (page.length < COLLECTION_PAGE_SIZE) break;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return rows.map(r => fromDb<T>(r, ip));
    });
  }

  async listColumns<T>(collectionName: string, ownerUid: string | undefined, columns: string): Promise<T[]> {
    const tbl = tableName(collectionName);
    const ip  = this.isProfile(collectionName);
    const selectedColumns = columns.trim() || '*';
    const key = cacheKey('listColumns', collectionName, { ownerUid: ownerUid ?? null, columns: selectedColumns });

    return readWithCache(key, async () => {
      const rows: Record<string, unknown>[] = [];
      for (let offset = 0; ; offset += COLLECTION_PAGE_SIZE) {
        let query = supabase.from(tbl).select(selectedColumns);
        if (ownerUid && !ip) {
          query = query.eq('user_id', ownerUid);
        }
        const { data, error } = await query
          .order('id', { ascending: true })
          .range(offset, offset + COLLECTION_PAGE_SIZE - 1);
        if (error) throw new Error(`[db.listColumns:${tbl}] ${error.message}`);
        const page = (data ?? []) as unknown as Record<string, unknown>[];
        rows.push(...page);
        if (page.length < COLLECTION_PAGE_SIZE) break;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return rows.map(r => fromDb<T>(r, ip));
    });
  }

  async find<T>(
    collectionName: string,
    field: string,
    value: unknown,
    limitCount?: number,
  ): Promise<T[]> {
    const tbl      = tableName(collectionName);
    const ip       = this.isProfile(collectionName);
    const dbField  = colToDb(field, ip);
    const key = cacheKey('find', collectionName, { field: dbField, value, limitCount: limitCount ?? null });

    return readWithCache(key, async () => {
      if (limitCount) {
        const { data, error } = await supabase.from(tbl).select('*').eq(dbField, value as string).limit(limitCount);
        if (error) throw new Error(`[db.find:${tbl}] ${error.message}`);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (data as any[]).map(r => fromDb<T>(r, ip));
      }
      const rows: Record<string, unknown>[] = [];
      for (let offset = 0; ; offset += COLLECTION_PAGE_SIZE) {
        const { data, error } = await supabase.from(tbl).select('*').eq(dbField, value as string)
          .order('id', { ascending: true }).range(offset, offset + COLLECTION_PAGE_SIZE - 1);
        if (error) throw new Error(`[db.find:${tbl}] ${error.message}`);
        const page = (data ?? []) as Record<string, unknown>[];
        rows.push(...page);
        if (page.length < COLLECTION_PAGE_SIZE) break;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return rows.map(r => fromDb<T>(r, ip));
    });
  }

  async findBy<T>(
    collectionName: string,
    filters: { field: string; value: unknown }[],
    limitCount?: number,
  ): Promise<T[]> {
    const tbl = tableName(collectionName);
    const ip  = this.isProfile(collectionName);
    const normalizedFilters = filters.map((filter) => ({
      field: colToDb(filter.field, ip),
      value: filter.value,
    }));
    const key = cacheKey('findBy', collectionName, {
      filters: normalizedFilters,
      limitCount: limitCount ?? null,
    });

    return readWithCache(key, async () => {
      if (limitCount) {
        let query = supabase.from(tbl).select('*');
        for (const filter of normalizedFilters) {
          query = query.eq(filter.field, filter.value as string);
        }
        const { data, error } = await query.limit(limitCount);
        if (error) throw new Error(`[db.findBy:${tbl}] ${error.message}`);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (data as any[]).map(r => fromDb<T>(r, ip));
      }
      const rows: Record<string, unknown>[] = [];
      for (let offset = 0; ; offset += COLLECTION_PAGE_SIZE) {
        let query = supabase.from(tbl).select('*');
        for (const filter of normalizedFilters) {
          query = query.eq(filter.field, filter.value as string);
        }
        const { data, error } = await query
          .order('id', { ascending: true })
          .range(offset, offset + COLLECTION_PAGE_SIZE - 1);
        if (error) throw new Error(`[db.findBy:${tbl}] ${error.message}`);
        const page = (data ?? []) as Record<string, unknown>[];
        rows.push(...page);
        if (page.length < COLLECTION_PAGE_SIZE) break;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return rows.map(r => fromDb<T>(r, ip));
    });
  }

  async get<T>(collectionName: string, id: string): Promise<T | null> {
    const tbl = tableName(collectionName);
    const ip  = this.isProfile(collectionName);
    const key = cacheKey('get', collectionName, { id });

    return readWithCache(key, async () => {
      const { data, error } = await supabase
        .from(tbl)
        .select('*')
        .eq('id', id)
        .single();

      if (error) {
        if (error.code === 'PGRST116') return null; // row not found
        throw new Error(`[db.get:${tbl}/${id}] ${error.message}`);
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return fromDb<T>(data as any, ip);
    });
  }

  async create<T extends { id?: string; uid?: string }>(
    collectionName: string,
    item: T,
  ): Promise<T> {
    const tbl = tableName(collectionName);
    const ip  = this.isProfile(collectionName);
    const row = toDb(item as Record<string, unknown>, ip);

    // Profiles use `id` as PK (set externally by auth trigger); other tables
    // use `id` from the item or let Postgres generate one.
    if (!row['id'] && !ip) {
      row['id'] = uuid();
    }

    if (isOffline()) {
      enqueueOfflineMutation({ operation: 'create', collectionName, row });
      invalidateDbCache(collectionName);
      return item as T;
    }

    const { data, error } = await supabase
      .from(tbl)
      .insert(row)
      .select()
      .single();

    if (error) throw new Error(`[db.create:${tbl}] ${error.message}`);
    invalidateDbCache(collectionName);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return fromDb<T>(data as any, ip);
  }

  async update<T>(collectionName: string, id: string, updates: unknown): Promise<T> {
    const tbl = tableName(collectionName);
    const ip  = this.isProfile(collectionName);
    const row = toDb(updates as Record<string, unknown>, ip);

    if (isOffline()) {
      enqueueOfflineMutation({ operation: 'update', collectionName, id, row });
      invalidateDbCache(collectionName);
      return { id, ...(updates as Record<string, unknown>) } as T;
    }

    const { data, error } = await supabase
      .from(tbl)
      .update(row)
      .eq('id', id)
      .select()
      .single();

    if (error) throw new Error(`[db.update:${tbl}/${id}] ${error.message}`);
    invalidateDbCache(collectionName);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return fromDb<T>(data as any, ip);
  }

  async delete(collectionName: string, id: string): Promise<void> {
    const tbl = tableName(collectionName);

    if (isOffline()) {
      enqueueOfflineMutation({ operation: 'delete', collectionName, id });
      invalidateDbCache(collectionName);
      return;
    }

    const { error } = await supabase.from(tbl).delete().eq('id', id);
    if (error) throw new Error(`[db.delete:${tbl}/${id}] ${error.message}`);
    invalidateDbCache(collectionName);
  }

  async listByDateRange<T>(collectionName: string, ownerUid: string, from: string, to: string): Promise<T[]> {
    const tbl = tableName(collectionName);
    const key = cacheKey('listRange', collectionName, { ownerUid, from, to });
    return readWithCache(key, async () => {
      const { data, error } = await supabase.from(tbl).select('*')
        .eq('user_id', ownerUid)
        .gte('date', from)
        .lte('date', to)
        .order('date', { ascending: false });
      if (error) throw new Error(`[db.listByDateRange:${tbl}] ${error.message}`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (data as any[]).map(r => fromDb<T>(r));
    });
  }

  /**
   * Aggregated sales report for the Reports/Analytics page.
   *
   * Calls the `get_sales_report(p_from, p_to)` RPC, which itself resolves the
   * owner via `get_owner_uid(auth.uid())` (so collaborators transparently see
   * the owner's data) and validates `ventas.read` permission on the server.
   *
   * The `ownerUid` arg is unused server-side (RPC uses auth.uid) but we keep
   * it in the cache key for symmetry with other helpers and to make cache
   * collisions across tenants impossible (defence in depth: any change to the
   * resolved owner — e.g. logout/login as a different collaborator — yields a
   * fresh key).
   */
  async getSalesReport(ownerUid: string, from: string, to: string): Promise<SalesReportData> {
    const key = `${REPORT_CACHE_PREFIX}:${ownerUid}:${from}:${to}`;
    return readWithCache(key, async () => {
      const [reportResponse, shippingResponse] = await Promise.all([
        supabase.rpc('get_sales_report', { p_from: from, p_to: to }),
        supabase.rpc('get_collected_shipping_report', { p_from: from, p_to: to }),
      ]);
      if (reportResponse.error) throw new Error(`[db.getSalesReport] ${reportResponse.error.message}`);
      if (shippingResponse.error) throw new Error(`[db.getCollectedShippingReport] ${shippingResponse.error.message}`);
      return {
        ...normalizeSalesReport(reportResponse.data),
        shippingCollected: reportNumber(shippingResponse.data),
      };
    });
  }

  async getUniqueSlug(baseSlug: string): Promise<string> {
    const { data, error } = await supabase.rpc('suggest_catalog_slug', { p_base_slug: baseSlug });
    if (error) throw new Error(`[db.getUniqueSlug] ${error.message}`);
    if (typeof data !== 'string') throw new Error('[db.getUniqueSlug] No se pudo sugerir un link disponible.');
    return data;
  }
}

export const db = new SupabaseDB();

async function drainOfflineQueue(actor: string): Promise<void> {
  while (!isOffline() && databaseActor === actor) {
    const mutation = readOfflineQueue(actor)[0];
    if (!mutation) return;
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || data.session?.user.id !== actor || databaseActor !== actor) return;
    // Pin the token used to authorize this operation, even if another tab signs in.
    const authorization = `Bearer ${data.session.access_token}`;
    const table = tableName(mutation.collectionName);
    let error: Error | null = null;

    if (mutation.operation === 'create') {
      const result = await supabase.from(table).insert(mutation.row ?? {}).setHeader('Authorization', authorization);
      error = result.error;
    } else if (mutation.operation === 'update') {
      const result = await supabase.from(table).update(mutation.row ?? {}).eq('id', mutation.id ?? '').setHeader('Authorization', authorization);
      error = result.error;
    } else {
      const result = await supabase.from(table).delete().eq('id', mutation.id ?? '').setHeader('Authorization', authorization);
      error = result.error;
    }

    if (error) return;
    // Read again so changes queued while the request was in flight are retained.
    writeOfflineQueue(readOfflineQueue(actor).filter(item => item.queueId !== mutation.queueId), actor);
    invalidateDbCache(mutation.collectionName);
  }
}

export function syncOfflineMutations(): Promise<void> {
  const actor = databaseActor;
  if (!actor || isOffline()) return Promise.resolve();
  const existing = syncJobs.get(actor);
  if (existing) return existing;
  const job = (async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.locks) {
        await navigator.locks.request(`rivastock-offline:${actor}`, () => drainOfflineQueue(actor));
      } else await drainOfflineQueue(actor);
    } catch {
      // Retain the queue on connection/storage failures; retry on reconnection.
    }
  })().finally(() => { syncJobs.delete(actor); });
  syncJobs.set(actor, job);
  return job;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { void syncOfflineMutations(); });
}

// ─── RPC helper ───────────────────────────────────────────────────────────────

export async function callRpc<T>(
  name: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const { data, error } = await supabase.rpc(name, params);
  if (error) throw new Error(`[rpc:${name}] ${error.message}`);
  const invalidations = RPC_INVALIDATIONS[name];
  if (invalidations) {
    invalidateDbCache(...invalidations);
    // Every sales mutation can change the linked customer ledger.
    if (invalidations.includes('sales')) invalidateDbCache('customer_transactions');
  }
  return data as T;
}

// ─── Supabase Storage helpers ─────────────────────────────────────────────────

export async function uploadToStorage(
  path: string,
  file: Blob,
  contentType?: string,
  cacheControl?: string,
): Promise<string> {
  const { error } = await supabase.storage
    .from('assets')
    .upload(path, file, { contentType, upsert: true, ...(cacheControl ? { cacheControl } : {}) });

  if (error) throw new Error(`[storage.upload:${path}] ${error.message}`);

  const { data } = supabase.storage.from('assets').getPublicUrl(path);
  return data.publicUrl;
}

export async function deleteFromStorage(pathOrUrl: string): Promise<void> {
  let storagePath: string;
  if (pathOrUrl.startsWith('http')) {
    const match = pathOrUrl.match(/\/assets\/(.+?)(\?|$)/);
    if (!match) {
      throw new Error('La imagen no corresponde al almacenamiento de productos.');
    }
    storagePath = decodeURIComponent(match[1]);
  } else {
    storagePath = pathOrUrl;
  }
  const { error } = await supabase.storage.from('assets').remove([storagePath]);
  if (error) throw new Error('No se pudo eliminar una imagen del almacenamiento.');
}

// ─── Re-export supabase client ────────────────────────────────────────────────
export { supabase };
