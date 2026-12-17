import { lazyWithRetry } from '../../lib/lazyWithRetry';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Modal from '../Modal';
import BarcodeScannerOverlay from '../BarcodeScannerOverlay';
import BottomSheet from '../mobile/BottomSheet';
import type { InventoryHolding, InventoryOwner, Product } from '../../types';
import { useAuth } from '../../AuthContext';
import { getInventoryOwnerName } from '../../lib/inventoryOwners';
import { getVisibleHoldingEconomics } from '../../lib/inventoryHoldings';
import { normalizeBarcode } from '../../lib/barcode';
import { getProductEditorRoute } from '../../lib/productEditorRoute';
import './mobileStock.css';
import type { MobileStockNotice } from './MobileStockList';
import type { MobileStockSort, MobileStockStatusFilter } from '../../lib/mobileStockFilters';
import type { AdjustProductStockInput } from '../../lib/stockAdjustments';

const MobileStockList = lazyWithRetry('src/components/stock/MobileStockList.tsx', () => import('./MobileStockList'));
const MobileProductDetail = lazyWithRetry('src/components/stock/MobileProductDetail.tsx', () => import('./MobileProductDetail'));
const MobileStockAdjustmentSheet = lazyWithRetry('src/components/stock/MobileStockAdjustmentSheet.tsx', () => import('./MobileStockAdjustmentSheet'));
const MovementHistoryPanel = lazyWithRetry('src/components/inventory/MovementHistoryPanel.tsx', () => import('../inventory/MovementHistoryPanel'));
const PAGE_SIZE = 30;

type ListPosition = { scrollTop: number; visibleLimit: number };

export function preloadMobileStockCriticalModules(): Promise<unknown[]> {
  return Promise.all([MobileStockList.preload(), MobileProductDetail.preload(), MobileStockAdjustmentSheet.preload()]);
}

function readStatus(value: string | null): MobileStockStatusFilter {
  return value === 'disponible' || value === 'no-disponible' || value === 'bajo' || value === 'reponer' ? value : 'all';
}

function readSort(value: string | null): MobileStockSort {
  return value === 'stock_asc' || value === 'price_desc' || value === 'price_asc' || value === 'recent' || value === 'name' ? value : 'name';
}

interface MobileProductEconomics {
  stock: number;
  minStock: number;
  purchaseCost: number;
  purchaseCostRange: [number, number];
  hasMixedPurchaseCosts: boolean;
}

export type MobileStockAction =
  | { type: 'start-code-selection' }
  | { type: 'cancel-code-selection' }
  | { type: 'generate-codes' }
  | { type: 'add-product' }
  | { type: 'open-resellers' }
  | { type: 'open-price-list' }
  | { type: 'download-price-list' }
  | { type: 'adjust-stock'; product: Product }
  | { type: 'toggle-catalog'; product: Product }
  | { type: 'print-barcode'; product: Product }
  | { type: 'share-product'; product: Product }
  | { type: 'delete-product'; product: Product }
  | { type: 'create-product-from-scan'; barcode: string }
  | { type: 'edit-product'; product: Product }
  | { type: 'retry-image-cleanup' };

interface Props {
  products: Product[];
  visibleHoldingsByProduct: ReadonlyMap<string, InventoryHolding[]>;
  owners: InventoryOwner[];
  ownersById: ReadonlyMap<string, InventoryOwner>;
  holdingsEnabled: boolean;
  loading: boolean;
  canWrite: boolean;
  canDelete: boolean;
  catalogSavingIds: ReadonlySet<string>;
  restockProductIds: ReadonlySet<string>;
  categories: Array<{ name: string }>;
  selectedIds: ReadonlySet<string>;
  selectingForCodes: boolean;
  bulkGenerating: boolean;
  pendingImageCleanupCount: number;
  imageCleanupRetrying: boolean;
  restockCount: number;
  onToggleSelect: (productId: string) => void;
  onAction: (action: MobileStockAction) => void | Promise<boolean>;
  onSaveStockAdjustment: (input: AdjustProductStockInput) => Promise<unknown>;
  operableInventoryOwnerIds: string[];
}

export default function MobileStockExperience({
  products,
  visibleHoldingsByProduct,
  owners,
  ownersById,
  holdingsEnabled,
  loading,
  canWrite,
  canDelete,
  catalogSavingIds,
  restockProductIds,
  categories,
  selectedIds,
  selectingForCodes,
  bulkGenerating,
  pendingImageCleanupCount,
  imageCleanupRetrying,
  restockCount,
  onToggleSelect,
  onAction,
  onSaveStockAdjustment,
  operableInventoryOwnerIds,
}: Props) {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const productId = params.get('producto');
  const product = productId ? products.find((item) => item.id === productId) ?? null : null;
  const editorOpen = getProductEditorRoute(location.search).isOpen;
  // Keep the position on the detail/editor history entry in case the phone reloads the tab.
  const position = useRef<ListPosition | null>(location.state?.stockList ?? null);
  const openedAdjustmentInAppRef = useRef(false);
  const adjustmentOpen = params.get('ajustar') === '1';
  const query = params.get('q') ?? '';
  const category = params.get('cat') ?? 'all';
  const owner = params.get('titular') ?? 'all';
  const status = readStatus(params.get('estado') ?? params.get('status'));
  const sort = readSort(params.get('orden'));
  const catalogOnly = params.get('catalogo') === '1';
  const [pendingSearch, setPendingSearch] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(() => position.current?.visibleLimit ?? PAGE_SIZE);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [unmatchedBarcode, setUnmatchedBarcode] = useState('');
  const [movementHistoryOpen, setMovementHistoryOpen] = useState(false);

  // Only filter actions write the URL. A POP or an editor transition must never
  // rewrite the destination with the filters from the previous render.
  const changeFilters = useCallback((changes: Record<string, string>) => {
    const next = new URLSearchParams(location.search);
    if (pendingSearch !== null) {
      if (pendingSearch) next.set('q', pendingSearch);
      else next.delete('q');
    }
    for (const [key, value] of Object.entries(changes)) {
      if (key === 'estado') next.delete('status');
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setPendingSearch(null);
    const serialized = next.toString();
    const search = serialized ? `?${serialized}` : '';
    if (search === location.search) return;
    setVisibleLimit(PAGE_SIZE);
    navigate({ pathname: location.pathname, search }, { replace: true, state: location.state });
  }, [location, navigate, pendingSearch]);

  useEffect(() => {
    if (pendingSearch === null) return;
    if (productId || editorOpen) {
      setPendingSearch(null);
      return;
    }
    const timer = window.setTimeout(() => changeFilters({}), 150);
    return () => window.clearTimeout(timer);
  }, [changeFilters, editorOpen, pendingSearch, productId]);

  const restoreListPosition = useCallback(() => {
    const saved = position.current;
    if (!saved) return;
    const container = document.querySelector<HTMLElement>('.app-content');
    if (!container) return;
    container.scrollTop = saved.scrollTop;
    // The mobile header and bottom bar come back after the editor unmounts.
    const frame = requestAnimationFrame(() => {
      if (position.current !== saved) return;
      container.scrollTop = saved.scrollTop;
      position.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const stockByProduct = useMemo(() => new Map(products.map((item) => [
    item.id,
    holdingsEnabled
      ? getVisibleHoldingEconomics(item, visibleHoldingsByProduct.get(item.id) ?? [], 'all').stock
      : item.stock,
  ])), [holdingsEnabled, products, visibleHoldingsByProduct]);
  const ownerTermsByProduct = useMemo(() => new Map(products.map((item) => {
    if (!holdingsEnabled) {
      const name = getInventoryOwnerName(item, owners);
      return [item.id, name ? [name] : []] as const;
    }
    const terms = (visibleHoldingsByProduct.get(item.id) ?? [])
      .map((holding) => ownersById.get(holding.inventoryOwnerId)?.name)
      .filter((name): name is string => Boolean(name));
    return [item.id, terms] as const;
  })), [holdingsEnabled, owners, ownersById, products, visibleHoldingsByProduct]);
  const ownerIdsByProduct = useMemo(() => new Map(products.map((item) => [
    item.id,
    new Set((visibleHoldingsByProduct.get(item.id) ?? []).map((holding) => holding.inventoryOwnerId)),
  ])), [products, visibleHoldingsByProduct]);
  const ownerSummaryByProduct = useMemo(() => new Map(products.flatMap((item) => {
    if (!holdingsEnabled) return [];
    const summary = (visibleHoldingsByProduct.get(item.id) ?? [])
      .map((holding) => {
        const name = ownersById.get(holding.inventoryOwnerId)?.name;
        return name ? `${name} ${holding.stock}` : null;
      })
      .filter((value): value is string => Boolean(value))
      .join(' · ');
    return summary ? [[item.id, summary] as const] : [];
  })), [holdingsEnabled, ownersById, products, visibleHoldingsByProduct]);
  const ownerStockSummary = product && holdingsEnabled
    ? (visibleHoldingsByProduct.get(product.id) ?? [])
      .map((holding) => {
        const name = ownersById.get(holding.inventoryOwnerId)?.name;
        return name ? `${name} ${holding.stock}` : null;
      })
      .filter((value): value is string => Boolean(value))
      .join(' · ')
    : undefined;
  const economics: MobileProductEconomics | undefined = product
    ? holdingsEnabled
      ? getVisibleHoldingEconomics(product, visibleHoldingsByProduct.get(product.id) ?? [], 'all')
      : {
        stock: product.stock,
        minStock: product.minStock,
        purchaseCost: product.purchasePrice,
        purchaseCostRange: [product.purchasePrice, product.purchasePrice],
        hasMixedPurchaseCosts: false,
      }
    : undefined;
  const categoryNames = useMemo(
    () => [...new Set(categories.map((item) => item.name))].sort((left, right) => left.localeCompare(right, 'es', { sensitivity: 'base' })),
    [categories],
  );
  const activeFilterCount = Number(category !== 'all') + Number(owner !== 'all')
    + Number(status !== 'all') + Number(sort !== 'name') + Number(catalogOnly);
  const filterOptions = useMemo(() => ({
    query,
    category,
    status: 'all' as const,
    sort,
    catalogOnly,
    ownerFilter: owner,
    holdingsEnabled,
    stockByProduct,
    ownerIdsByProduct,
    ownerTermsByProduct,
    restockProductIds,
  }), [catalogOnly, category, query, holdingsEnabled, owner, ownerIdsByProduct, ownerTermsByProduct, restockProductIds, sort, stockByProduct]);
  const notice = useMemo<MobileStockNotice | undefined>(() => {
    if (pendingImageCleanupCount > 0) return {
      key: 'image-cleanup',
      message: `No se pudieron eliminar ${pendingImageCleanupCount} imágenes del almacenamiento. Podés reintentar la limpieza.`,
      actionLabel: imageCleanupRetrying ? 'Reintentando…' : 'Reintentar',
      onAction: () => { void onAction({ type: 'retry-image-cleanup' }); },
    };
    if (!holdingsEnabled) return {
      key: 'holdings-disabled',
      message: 'El stock compartido por titular está desactivado. Podés configurarlo desde el negocio.',
      actionLabel: 'Configurar',
      onAction: () => navigate('/config?tab=owners'),
    };
    if (restockCount > 0) return {
      key: 'restock',
      message: `${restockCount} existencia${restockCount === 1 ? '' : 's'} necesita${restockCount === 1 ? '' : 'n'} atención.`,
      actionLabel: 'Ver reposición',
      onAction: () => changeFilters({ estado: 'reponer' }),
    };
    return undefined;
  }, [changeFilters, holdingsEnabled, imageCleanupRetrying, navigate, onAction, pendingImageCleanupCount, restockCount]);
  const catalogLink = product?.showInCatalog && user?.catalogSlug
    ? `${window.location.origin}/catalogo/${encodeURIComponent(user.catalogSlug)}/${encodeURIComponent(product.id)}`
    : null;

  const openStockAdjustment = (item: Product) => {
    openedAdjustmentInAppRef.current = true;
    const params = new URLSearchParams(location.search);
    params.set('producto', item.id);
    params.set('ajustar', '1');
    navigate({ pathname: location.pathname, search: `?${params.toString()}` }, { state: location.state });
  };

  const closeStockAdjustment = () => {
    if (openedAdjustmentInAppRef.current) {
      openedAdjustmentInAppRef.current = false;
      navigate(-1);
      return;
    }
    const params = new URLSearchParams(location.search);
    params.delete('ajustar');
    const query = params.toString();
    navigate({ pathname: location.pathname, search: query ? `?${query}` : '' }, { replace: true, state: location.state });
  };

  const handleScan = (value: string) => {
    const barcode = normalizeBarcode(value);
    const match = products.find((item) => normalizeBarcode(item.barcode ?? '') === barcode);
    setScannerOpen(false);
    if (match) openProduct(match);
    else setUnmatchedBarcode(barcode);
  };

  const openProduct = (item: Product) => {
    const params = new URLSearchParams(location.search);
    params.set('producto', item.id);
    const scrollContainer = document.querySelector<HTMLElement>('.app-content');
    position.current = { scrollTop: scrollContainer?.scrollTop ?? 0, visibleLimit };
    const currentState = location.state && typeof location.state === 'object' ? location.state as Record<string, unknown> : {};
    navigate({ pathname: location.pathname, search: `?${params.toString()}` }, {
      state: { ...currentState, fromMobileStock: true, stockList: position.current },
    });
  };

  const deleteProduct = async (item: Product): Promise<boolean> => {
    const deleted = await onAction({ type: 'delete-product', product: item });
    if (!deleted) return false;
    if (productId === item.id) {
      const params = new URLSearchParams(location.search);
      params.delete('producto');
      params.delete('editar');
      const query = params.toString();
      navigate({ pathname: location.pathname, search: query ? `?${query}` : '' }, { replace: true, state: {} });
    }
    return true;
  };

  // Stock owns the editor, including direct links and restored drafts.
  if (editorOpen) return null;

  if (productId && !adjustmentOpen) {
    return <Suspense fallback={<div role="status" className="min-h-[60dvh] animate-pulse rounded-2xl bg-[var(--surface-muted)] lg:hidden" />}>
      <MobileProductDetail
        product={product}
        loading={loading}
        economics={economics}
        ownerStockSummary={ownerStockSummary}
        canWrite={canWrite}
        canDelete={canDelete}
        catalogSaving={Boolean(product && catalogSavingIds.has(product.id))}
        catalogLink={catalogLink}
        onBack={() => {
          const state = location.state as { fromMobileStock?: boolean } | null;
          if (state?.fromMobileStock) navigate(-1);
          else {
            params.delete('producto');
            navigate({ pathname: '/stock', search: params.toString() }, { replace: true });
          }
        }}
        onSell={(item) => navigate(`/pos?producto=${encodeURIComponent(item.id)}`)}
        onShareProduct={(item) => { void onAction({ type: 'share-product', product: item }); }}
        onEdit={(item) => { void onAction({ type: 'edit-product', product: item }); }}
        onAdjustStock={openStockAdjustment}
        onToggleCatalog={(item) => { void onAction({ type: 'toggle-catalog', product: item }); }}
        onPrintBarcode={(item) => { void onAction({ type: 'print-barcode', product: item }); }}
        onOpenResellerList={() => { void onAction({ type: 'open-resellers' }); }}
        onOpenAllMovements={(item) => navigate(`/config?tab=owners&producto=${encodeURIComponent(item.id)}`)}
        onDelete={deleteProduct}
      />
    </Suspense>;
  }

  if (product && adjustmentOpen) {
    return <Suspense fallback={<div role="status" className="fixed inset-0 z-[90] animate-pulse bg-[var(--surface)] lg:hidden" />}>
      <MobileStockAdjustmentSheet
        product={product}
        holdings={visibleHoldingsByProduct.get(product.id) ?? []}
        owners={owners}
        operableInventoryOwnerIds={operableInventoryOwnerIds}
        holdingsEnabled={holdingsEnabled}
        canWrite={canWrite}
        onClose={closeStockAdjustment}
        onSave={onSaveStockAdjustment}
        onOpenIntake={() => navigate('/ingresos')}
      />
    </Suspense>;
  }

  return <Suspense fallback={<div role="status" className="min-h-[60dvh] animate-pulse rounded-2xl bg-[var(--surface-muted)] lg:hidden" />}>
    <MobileStockList
      onListReady={restoreListPosition}
      products={products}
      filterOptions={filterOptions}
      statusFilter={status}
      visibleLimit={visibleLimit}
      onShowMore={() => setVisibleLimit((value) => value + PAGE_SIZE)}
      inventoryCount={products.length}
      categories={categoryNames}
      owners={owners}
      holdingsEnabled={holdingsEnabled}
      selectedIds={selectedIds}
      selectingForCodes={selectingForCodes}
      canWrite={canWrite}
      loading={loading}
      stockByProduct={stockByProduct}
      ownerSummaryByProduct={ownerSummaryByProduct}
      activeFilterCount={activeFilterCount}
      search={pendingSearch ?? query}
      category={category}
      owner={owner}
      status={status}
      sort={sort}
      catalogOnly={catalogOnly}
      notice={notice}
      onSearchChange={setPendingSearch}
      onCategoryChange={(value) => changeFilters({ cat: value === 'all' ? '' : value })}
      onOwnerChange={(value) => changeFilters({ titular: value === 'all' ? '' : value })}
      onStatusChange={(value) => changeFilters({ estado: value === 'all' ? '' : value })}
      onSortChange={(value) => changeFilters({ orden: value === 'name' ? '' : value })}
      onCatalogOnlyChange={(value) => changeFilters({ catalogo: value ? '1' : '' })}
      onClearFilters={() => changeFilters({ q: '', cat: '', titular: '', estado: '', orden: '', catalogo: '' })}
      onOpenProduct={openProduct}
      onToggleSelect={onToggleSelect}
      onStartCodeSelection={() => { void onAction({ type: 'start-code-selection' }); }}
      onCancelCodeSelection={() => { void onAction({ type: 'cancel-code-selection' }); }}
      onGenerateCodes={() => { void onAction({ type: 'generate-codes' }); }}
      bulkGenerating={bulkGenerating}
      onAddProduct={() => { void onAction({ type: 'add-product' }); }}
      onOpenScanner={() => setScannerOpen(true)}
      onOpenResellerList={() => { void onAction({ type: 'open-resellers' }); }}
      onOpenPriceList={() => { void onAction({ type: 'open-price-list' }); }}
      onDownloadPriceList={() => { void onAction({ type: 'download-price-list' }); }}
      onOpenMovementHistory={() => setMovementHistoryOpen(true)}
    />
    <BarcodeScannerOverlay
      isOpen={scannerOpen}
      onClose={() => setScannerOpen(false)}
      title="Escanear código del producto"
      onScan={handleScan}
    />
    <Modal
      isOpen={Boolean(unmatchedBarcode)}
      onClose={() => setUnmatchedBarcode('')}
      title="No encontramos ese producto"
      className="max-w-md"
    >
      <div className="space-y-4 p-5">
        <p className="text-sm text-slate-600 dark:text-slate-300">¿Crear un producto con este código?</p>
        <p className="rounded-xl bg-slate-100 px-3 py-2 font-mono text-sm dark:bg-slate-800">{unmatchedBarcode}</p>
        <div className="flex gap-2">
          <button type="button" onClick={() => setUnmatchedBarcode('')} className="min-h-11 flex-1 rounded-xl border border-slate-200 font-semibold dark:border-slate-700">Cancelar</button>
          <button type="button" onClick={() => { const code = unmatchedBarcode; setUnmatchedBarcode(''); void onAction({ type: 'create-product-from-scan', barcode: code }); }} className="min-h-11 flex-1 rounded-xl bg-[#365fad] font-semibold text-white">Crear producto</button>
        </div>
      </div>
    </Modal>
    {movementHistoryOpen && <BottomSheet title="Historial de movimientos" titleId="mobile-stock-movements-title" closeLabel="Cerrar historial" onClose={() => setMovementHistoryOpen(false)}>
      <div className="max-h-[70dvh] overflow-auto pb-2">
        <Suspense fallback={<p role="status" className="py-4 text-sm text-[var(--ink-muted)]">Cargando movimientos…</p>}>
          <MovementHistoryPanel />
        </Suspense>
      </div>
    </BottomSheet>}
  </Suspense>;
}
