import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  Building2,
  Download,
  Eye,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Pencil,
  PackageCheck,
  PackagePlus,
  Save,
  Search,
  Sparkles,
  Store,
  Power,
} from 'lucide-react';
import type {
  CatalogConfig,
  Category,
  InventoryHolding,
  InventoryOwner,
  MinimumOrderRule,
  PriceList,
  PriceListAvailability,
  PriceListItem,
  PriceListPricingMode,
  Product,
  ResellerSupplierList,
  ResellerSupplierOrderRound,
  Supplier,
  ResellerCatalogSettings,
} from '../types';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  configureResellerPriceList,
  configureResellerPricingAdvisor,
  ensureResellerPriceList,
  loadResellerPriceList,
  loadResellerSupplierListPricing,
  loadResellerSupplierLists,
  loadResellerSupplierRounds,
  saveResellerPriceList,
  saveResellerBuyingPolicy,
  saveResellerMarginRules,
  saveResellerSupplierList,
  saveResellerSupplierListPricingBatch,
  saveSupplierCatalogExchangeRate,
  toggleResellerSupplierList,
} from '../lib/priceLists';
import { db, deleteFromStorage, fromDb, invalidateDbCache, toDb } from '../lib/db';
import { supabase, supabaseProjectUrl } from '../lib/supabase';
import { acknowledgeSupplierCapture, fetchSupplierCaptureImage, receiveSupplierExtensionCapture, requestSupplierCaptureChunk } from '../lib/supplierExtensionCapture';
import { normalizeBarcode } from '../lib/barcode';
import { buildAvailabilityMap, buildPriceListProducts, resolvePriceListPrice } from '../lib/priceListPricing';
import { createPriceListPdf } from '../lib/priceListPdf';
import { getCommercialRuleMessage } from '../lib/commercialRules';
import { DEFAULT_RESELLER_BUYING_POLICY } from '../lib/resellerBuyingPolicy';
import { getResellerProductEconomics } from '../lib/resellerProductEconomics';
import {
  calculateResellerMarginSuggestion,
  DEFAULT_RESELLER_MARGIN_RULES,
  normalizeResellerMarginRules,
  selectMarginSimulatorProducts,
  validateResellerMarginRules,
  type ResellerMarginRules,
} from '../lib/resellerMarginRules';
import { getProductPhotoUrls, getProductThumbnailUrl } from '../lib/productPhotos';
import {
  getResellerPricingAdvice,
  matchesResellerPricingAdviceFilter,
  type ResellerPricingAdviceFilter,
} from '../lib/resellerPricingAdvisor';
import { showToast } from '../lib/toast';
import { cn, formatCurrency } from '../lib/utils';
import { createAIJob, getAIJob } from '../lib/aiBridge';
import { buildSupplierListAiBatches, buildSupplierListAiPrompt, parseSupplierListAiOutput, parseSupplierListRows, type SupplierListDraftRow } from '../lib/supplierListImport';
import { extractSupplierListCatalog, extractSupplierListFileText, fetchRivaCatalogImage, fetchSupplierCatalogImage, parseSupplierListText } from '../lib/supplierListImportSource';
import { planSupplierImport, resolveSupplierImportCategory, type SupplierImportReviewEntry } from '../lib/supplierImportReview';
import {
  clearSupplierProductNoPriceStatus,
  getSupplierImportMatchingProducts,
  getSupplierProductIdsAfterImport,
  markSupplierProductWithoutPrice,
  SUPPLIER_IMPORT_PRICE_STATUS_FIELD,
} from '../lib/supplierImportProductStatus';
import { getSupplierCatalogImageUrl, hasProductPhoto, shouldReplaceWithSupplierPhoto, withImportedProductPhoto, withImportedProductPhotos } from '../lib/supplierCatalogPhoto';
import { getRivaCatalogStoragePath } from '../lib/rivaCatalogSupplierImport';
import { prepareSupplierCatalogPhoto, uploadPreparedSupplierCatalogPhoto } from '../lib/supplierListPhotos';
import { processSupplierPhotoBatch } from '../lib/supplierImportPhotoBatch';
import { SUPPLIER_PHOTO_TIMEOUT_MS, withSupplierPhotoTimeout } from '../lib/supplierPhotoTimeout';
import { buildSupplierCategoryReviewGroups, buildSupplierCategorySuggestionPrompt, normalizeSupplierCategoryKey, parseSupplierCategoryAiOutput, suggestSupplierCategoryId, type SupplierCategoryReviewGroup } from '../lib/resellerCatalogCategories';
import { loadSupplierCategoryMappings, saveSupplierCategoryMappings, supplierCategoryMappingKey } from '../lib/supplierCategoryMappings';
import { createSupplierPhotoOcrWorker, getActiveSupplierPhotoReview, inspectSupplierPhotoBrand, isSupplierPhotoReviewBlocking, normalizeSupplierImportRow, supplierPhotoReviewFields, type SupplierPhotoBrandIndicators, type SupplierPhotoReview } from '../lib/supplierPrivacy';
import { getSupplierAssetStoragePath } from '../lib/supplierPhotoStorage';
import { useMobileAppChrome } from '../hooks/useMobileAppChrome';
import { getSupplierImportStoragePaths, previewSupplierImportRemoval, removeSupplierImportBatch, type SupplierImportRemovalPreview } from '../lib/resellerSupplierRemoval';
import { applyResellerPriceListBulkMutations, getBulkActionProductIds, toPriceListBulkRow, type ResellerPriceListBulkMutation, type ResellerPriceListBulkProgress } from '../lib/resellerPriceListBulk';
import { assertStorageUploadAllowed } from '../lib/platformStorage';
import ProductThumbnail from './stock/ProductThumbnail';
import SuperOffersManager from './resellers/SuperOffersManager';
import NumberField from './NumberField';
import MoneyInput from './MoneyInput';
import Modal from './Modal';
import SupplierOrderRoundManager from './resellers/SupplierOrderRoundManager';
import ResellerMarginAssistant, { type MarginSimulatorProduct } from './resellers/ResellerMarginAssistant';
import SupplierListPhotoPicker from './resellers/SupplierListPhotoPicker';
import './resellers/ResellerPage.css';

function ResellerPortal({ children }: { children: React.ReactNode }) {
  return createPortal(<div className="reseller-module-page contents">{children}</div>, document.body);
}

type ResellerPageTab = 'summary' | 'prices' | 'providers' | 'orders' | 'super-offers' | 'settings';
const RESELLER_PAGE_TABS: readonly ResellerPageTab[] = ['summary', 'prices', 'providers', 'orders', 'settings'];

interface ResellerPriceListModalProps {
  isOpen: boolean;
  displayMode?: 'modal' | 'page';
  publicCatalogUrl?: string;
  onClose: () => void;
  ownerUid: string;
  products: Product[];
  categories: Category[];
  businessName: string;
  currencySymbol?: string;
  inventoryOwners: InventoryOwner[];
  holdings: InventoryHolding[];
  holdingsEnabled: boolean;
  canWrite: boolean;
  onCreateProduct: (context?: SupplierProductCreationContext) => void;
  onEditCatalogProduct: (product: Product) => void;
  onPromoteToStock: (product: Product) => void;
  onProductsImported: (products: Product[]) => void;
  onProductsRemoved?: (productIds: string[]) => void;
  onCategoriesRemoved?: (categoryIds: string[]) => void;
  onPendingImageCleanup?: (paths: string[]) => void;
}

export interface SupplierProductCreationContext {
  priceListId: string;
  supplierId: string;
  productIds: string[];
  initialDraft?: {
    name: string;
    supplierCost: number;
    category: string;
    marginPercent: number;
    roundingStep: 0 | 100 | 500;
    listBasePrice: number;
    photoFile?: File;
  };
}

interface SupplierPricingSummary {
  averageMarginPercent: number | null;
  lastImportedAt: string | null;
}

function formatSupplierImportDate(value: string | null): string {
  if (!value) return 'Sin importaciones';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Sin importaciones';
  return `Última importación: ${new Intl.DateTimeFormat('es-AR', { dateStyle: 'short' }).format(date)}`;
}

function supplierPhotoIndicators(supplier: Supplier | undefined, sourceUrl: string): SupplierPhotoBrandIndicators {
  return {
    supplierName: supplier?.name,
    catalogUrl: supplier?.catalogUrl,
    sourceUrl,
    phone: supplier?.phone,
  };
}

function getSupplierImportImageUrls(
  row: SupplierListDraftRow,
  supplierUrl: string,
  isRivaCatalogSource: boolean,
): string[] {
  const candidates = row.imageUrls?.length ? row.imageUrls : [row.imageUrl];
  return Array.from(new Set(candidates.flatMap(rawUrl => {
    if (!rawUrl) return [];
    if (isRivaCatalogSource) return getRivaCatalogStoragePath(rawUrl) ? [rawUrl] : [];
    const imageUrl = getSupplierCatalogImageUrl(rawUrl, supplierUrl);
    return imageUrl ? [imageUrl] : [];
  })));
}

function yieldToBrowser(): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, 0));
}

const buildDraftItem = (product: Product, list: PriceList, index: number): PriceListItem => ({
  id: crypto.randomUUID(),
  ownerUid: list.ownerUid,
  priceListId: list.id,
  productId: product.id,
  pricingMode: 'default',
  discountPercent: null,
  fixedPrice: null,
  availability: product.stock > 0 ? 'in_stock' : 'on_order',
  sortOrder: index,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});
const PRICE_LIST_PAGE_SIZE = 50;
const SUPPLIER_CAPTURE_PHOTO_TIMEOUT_MS = SUPPLIER_PHOTO_TIMEOUT_MS.extensionResponse + SUPPLIER_PHOTO_TIMEOUT_MS.catalogDownload;
const SUPPLIER_CAPTURE_PROXY_INTERVAL_MS = 550;
const pendingSupplierCapturePhotos = new Map<string, Promise<File>>();
let nextSupplierCaptureProxyAt = 0;

type PriceListBulkAction = 'add' | 'remove' | PriceListAvailability;
type PriceListBulkUndo =
  | { type: 'remove'; items: PriceListItem[] }
  | { type: 'add'; productIds: string[] }
  | { type: 'availability'; items: Array<Pick<PriceListItem, 'productId' | 'availability'>> }
  | { type: 'prices'; items: PriceListItem[] };
type PriceListBulkConfirmation = {
  action: PriceListBulkAction;
  productIds: string[];
  previousItems: PriceListItem[];
};
type ResellerSettingsSnapshot = {
  publicEnabled: boolean;
  discount: number;
  buyingPolicy: string;
  minimumRule: MinimumOrderRule;
  minimumOrderAmount: number;
  minimumOrderQuantity: number;
  minimumProfitMarginPercent: number;
  targetResellerDiscountPercent: number;
};
type SupplierImportAddConfirmation = {
  count: number;
  noPriceCount: number;
  withPhoto: boolean;
  filterText: string;
};

type MarginApplyConfirmation = {
  previousItems: PriceListItem[];
  nextItems: PriceListItem[];
};

function fetchSupplierCapturePhotoWithFallback(captureId: string, sourceUrl: string, supplierUrl: string, timeoutMs: number): Promise<File> {
  const key = `${captureId}\u0000${sourceUrl}`;
  const pending = pendingSupplierCapturePhotos.get(key);
  if (pending) return pending;

  const request = (async () => {
    try {
      return await fetchSupplierCaptureImage(captureId, sourceUrl, timeoutMs);
    } catch (extensionError) {
      try {
        const now = Date.now();
        const proxyRequestAt = Math.max(now, nextSupplierCaptureProxyAt);
        nextSupplierCaptureProxyAt = proxyRequestAt + SUPPLIER_CAPTURE_PROXY_INTERVAL_MS;
        if (proxyRequestAt > now) await new Promise(resolve => window.setTimeout(resolve, proxyRequestAt - now));
        return await fetchSupplierCatalogImage(sourceUrl, supplierUrl);
      } catch {
        throw extensionError;
      }
    }
  })();
  pendingSupplierCapturePhotos.set(key, request);
  void request.then(
    () => { if (pendingSupplierCapturePhotos.get(key) === request) pendingSupplierCapturePhotos.delete(key); },
    () => { if (pendingSupplierCapturePhotos.get(key) === request) pendingSupplierCapturePhotos.delete(key); },
  );
  return request;
}

function sameResellerSettings(left: ResellerSettingsSnapshot | null, right: ResellerSettingsSnapshot): boolean {
  return Boolean(left
    && left.publicEnabled === right.publicEnabled
    && left.discount === right.discount
    && left.buyingPolicy === right.buyingPolicy
    && left.minimumRule === right.minimumRule
    && left.minimumOrderAmount === right.minimumOrderAmount
    && left.minimumOrderQuantity === right.minimumOrderQuantity
    && left.minimumProfitMarginPercent === right.minimumProfitMarginPercent
    && left.targetResellerDiscountPercent === right.targetResellerDiscountPercent);
}

function SupplierImportPhotoPreview({
  sourceUrl,
  supplierUrl,
  captureId,
  file,
  isRivaCatalogSource = false,
  onFailure,
}: {
  sourceUrl: string;
  supplierUrl: string;
  captureId?: string | null;
  file?: File;
  isRivaCatalogSource?: boolean;
  onFailure: () => void;
}) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const onFailureRef = useRef(onFailure);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => { onFailureRef.current = onFailure; }, [onFailure]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let active = true;
    let requested = false;
    let objectUrl: string | null = null;
    setFailed(false);
    setPreviewUrl(null);
    const load = async () => {
      if (requested) return;
      requested = true;
      try {
        const image = file ?? (isRivaCatalogSource
          ? await fetchRivaCatalogImage(sourceUrl)
          : captureId
            ? await fetchSupplierCapturePhotoWithFallback(captureId, sourceUrl, supplierUrl, SUPPLIER_PHOTO_TIMEOUT_MS.extensionResponse)
            : await fetchSupplierCatalogImage(sourceUrl, supplierUrl));
        objectUrl = URL.createObjectURL(image);
        if (active) setPreviewUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      } catch {
        if (active) {
          setFailed(true);
          onFailureRef.current();
        }
      }
    };
    if (typeof IntersectionObserver === 'undefined') void load();
    else {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect();
          void load();
        }
      }, { rootMargin: '80px' });
      observer.observe(container);
      return () => {
        active = false;
        observer.disconnect();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [captureId, file, isRivaCatalogSource, sourceUrl, supplierUrl]);

  return (
    <span ref={containerRef} data-testid="supplier-import-photo-preview" className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--surface-2)] text-[10px] text-[var(--ink-muted)]">
      {previewUrl ? <img data-testid="supplier-import-photo-image" src={previewUrl} alt="" className="size-full object-cover" /> : failed ? 'Sin foto' : 'Cargando foto'}
    </span>
  );
}

export default function ResellerPriceListModal({
  isOpen,
  displayMode = 'modal',
  publicCatalogUrl,
  onClose,
  ownerUid,
  products,
  categories,
  businessName,
  currencySymbol,
  inventoryOwners,
  holdings,
  holdingsEnabled,
  canWrite,
  onCreateProduct,
  onEditCatalogProduct,
  onPromoteToStock,
  onProductsImported,
  onProductsRemoved,
  onCategoriesRemoved,
  onPendingImageCleanup,
}: ResellerPriceListModalProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const [pageTab, setPageTab] = useState<ResellerPageTab>(() => {
    if (location.pathname === '/super-ofertas') return 'super-offers';
    const requestedTab = searchParams.get('tab');
    return RESELLER_PAGE_TABS.includes(requestedTab as ResellerPageTab) ? requestedTab as ResellerPageTab : 'summary';
  });
  const [list, setList] = useState<PriceList | null>(null);
  const [items, setItems] = useState<PriceListItem[]>([]);
  const [discount, setDiscount] = useState(20);
  const [buyingPolicy, setBuyingPolicy] = useState(DEFAULT_RESELLER_BUYING_POLICY);
  const [publicEnabled, setPublicEnabled] = useState(false);
  const [accessCodeDialogOpen, setAccessCodeDialogOpen] = useState(false);
  const [newAccessCode, setNewAccessCode] = useState('');
  const [repeatedAccessCode, setRepeatedAccessCode] = useState('');
  const [showAccessCode, setShowAccessCode] = useState(false);
  const [savingAccessCode, setSavingAccessCode] = useState(false);
  const [minimumRule, setMinimumRule] = useState<MinimumOrderRule>('none');
  const [minimumOrderAmount, setMinimumOrderAmount] = useState(0);
  const [minimumOrderQuantity, setMinimumOrderQuantity] = useState(0);
  const [minimumProfitMarginPercent, setMinimumProfitMarginPercent] = useState(25);
  const [targetResellerDiscountPercent, setTargetResellerDiscountPercent] = useState(15);
  const [marginRules, setMarginRules] = useState<ResellerMarginRules>(DEFAULT_RESELLER_MARGIN_RULES);
  const [marginRulesSaveStatus, setMarginRulesSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [search, setSearch] = useState('');
  const [productListSourceFilter, setProductListSourceFilter] = useState('all');
  const [priceListInclusionFilter, setPriceListInclusionFilter] = useState<'all' | 'included' | 'excluded'>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [priceMinFilter, setPriceMinFilter] = useState('');
  const [priceMaxFilter, setPriceMaxFilter] = useState('');
  const [profitMinFilter, setProfitMinFilter] = useState('');
  const [profitMaxFilter, setProfitMaxFilter] = useState('');
  const [marginMinFilter, setMarginMinFilter] = useState('');
  const [marginMaxFilter, setMarginMaxFilter] = useState('');
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'in_stock' | 'on_order' | 'out_of_stock'>('all');
  const [withoutPhotoFilter, setWithoutPhotoFilter] = useState(false);
  const [uncategorizedFilter, setUncategorizedFilter] = useState(false);
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false);
  const [catalogConfig, setCatalogConfig] = useState<CatalogConfig | null>(null);
  const [resellerCategorySettings, setResellerCategorySettings] = useState<ResellerCatalogSettings>({ mode: 'all', categoryIds: [], showOtherProducts: true });
  const [catalogCategorySaveStatus, setCatalogCategorySaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [marginFilter, setMarginFilter] = useState<'all' | 'low'>('all');
  const [advisorFilter, setAdvisorFilter] = useState<ResellerPricingAdviceFilter>('all');
  const [supplierLists, setSupplierLists] = useState<ResellerSupplierList[]>([]);
  const [supplierRounds, setSupplierRounds] = useState<ResellerSupplierOrderRound[]>([]);
  const [supplierPricingSummaries, setSupplierPricingSummaries] = useState<Record<string, SupplierPricingSummary>>({});
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(null);
  const [supplierDraftProductIds, setSupplierDraftProductIds] = useState<string[]>([]);
  const [supplierProductSearch, setSupplierProductSearch] = useState('');
  const [supplierSaving, setSupplierSaving] = useState(false);
  const [removalSupplier, setRemovalSupplier] = useState<{ listId: string; name: string } | null>(null);
  const [removalPreview, setRemovalPreview] = useState<SupplierImportRemovalPreview | null>(null);
  const [removalTypedName, setRemovalTypedName] = useState('');
  const [removalProgress, setRemovalProgress] = useState<{ done: number; total: number } | null>(null);
  const [removalBusy, setRemovalBusy] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [selectedPriceProductIds, setSelectedPriceProductIds] = useState<Set<string>>(() => new Set());
  const [bulkActionsMenuOpen, setBulkActionsMenuOpen] = useState(false);
  const [priceProductPage, setPriceProductPage] = useState(0);
  const [editingPriceProductId, setEditingPriceProductId] = useState<string | null>(null);
  const editingPriceSheetRef = useRef<HTMLElement>(null);
  const [bulkConfirmation, setBulkConfirmation] = useState<PriceListBulkConfirmation | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<ResellerPriceListBulkProgress | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkUndo, setBulkUndo] = useState<PriceListBulkUndo | null>(null);
  const [marginApplyConfirmation, setMarginApplyConfirmation] = useState<MarginApplyConfirmation | null>(null);
  const [marginApplyError, setMarginApplyError] = useState<string | null>(null);
  const [supplierImportConfirmation, setSupplierImportConfirmation] = useState<SupplierImportAddConfirmation | null>(null);
  const [supplierCategoryMappings, setSupplierCategoryMappings] = useState<Map<string, string>>(() => new Map());
  const [supplierCategoryMappingsLoaded, setSupplierCategoryMappingsLoaded] = useState(false);
  const [supplierCategoryOrganizationOpen, setSupplierCategoryOrganizationOpen] = useState(false);
  const [supplierCategorySelections, setSupplierCategorySelections] = useState<Record<string, string>>({});
  const [supplierCategoryOrganizationBusy, setSupplierCategoryOrganizationBusy] = useState(false);
  const [supplierCategoryOrganizationError, setSupplierCategoryOrganizationError] = useState<string | null>(null);
  const supplierCategoryAiRequestKey = useRef('');
  const [settingsSaveStatus, setSettingsSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const settingsSaveInProgress = useRef(false);
  const queuedSettingsSave = useRef<ResellerSettingsSnapshot | null>(null);
  const savedSettingsSnapshot = useRef<ResellerSettingsSnapshot | null>(null);
  const savedMarginRulesSnapshot = useRef(JSON.stringify(DEFAULT_RESELLER_MARGIN_RULES));
  const settingsSnapshot = useMemo<ResellerSettingsSnapshot>(() => ({
    publicEnabled,
    discount,
    buyingPolicy,
    minimumRule,
    minimumOrderAmount,
    minimumOrderQuantity,
    minimumProfitMarginPercent,
    targetResellerDiscountPercent,
  }), [buyingPolicy, discount, minimumOrderAmount, minimumOrderQuantity, minimumProfitMarginPercent, minimumRule, publicEnabled, targetResellerDiscountPercent]);
  const currentSettingsSnapshot = useRef(settingsSnapshot);
  currentSettingsSnapshot.current = settingsSnapshot;
  const pricePageSelectAllRef = useRef<HTMLInputElement>(null);
  const [supplierImportRows, setSupplierImportRows] = useState<SupplierListDraftRow[]>([]);
  const [supplierRivaCatalogSource, setSupplierRivaCatalogSource] = useState<{ slug: string; businessName: string } | null>(null);
  const [supplierRivaCatalogShowInCatalog, setSupplierRivaCatalogShowInCatalog] = useState(true);
  const [supplierImportPhotoFiles, setSupplierImportPhotoFiles] = useState<Record<number, File>>({});
  const [supplierImportScreenshot, setSupplierImportScreenshot] = useState<File | null>(null);
  const [supplierImportFileName, setSupplierImportFileName] = useState('');
  const [supplierImportStep, setSupplierImportStep] = useState<1 | 2 | 3>(1);
  const [supplierImportSourceType, setSupplierImportSourceType] = useState<'link' | 'extension' | 'pdf' | 'spreadsheet' | 'photo'>('link');
  const [supplierImportCurrency, setSupplierImportCurrency] = useState<string | null>(null);
  const [supplierImportRateNotice, setSupplierImportRateNotice] = useState<string | null>(null);
  const [supplierImportUsdRate, setSupplierImportUsdRate] = useState(() => {
    try { return Number(localStorage.getItem('rivastock:supplier-import-usd-rate')) || 0; } catch { return 0; }
  });
  const [supplierImportSearch, setSupplierImportSearch] = useState('');
  const [supplierImportCategoryFilter, setSupplierImportCategoryFilter] = useState('');
  const [supplierImportPage, setSupplierImportPage] = useState(0);
  const [supplierImportBatchProgress, setSupplierImportBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [supplierImportPhotoProgress, setSupplierImportPhotoProgress] = useState<{ done: number; total: number } | null>(null);
  const [supplierImportOnlyPhotos, setSupplierImportOnlyPhotos] = useState(true);
  const [supplierImportPhotoFailures, setSupplierImportPhotoFailures] = useState(0);
  const [supplierImportPhotoFailedRows, setSupplierImportPhotoFailedRows] = useState<number[]>([]);
  const [supplierPhotoOcrProgress, setSupplierPhotoOcrProgress] = useState<{ done: number; total: number } | null>(null);
  const [supplierPhotoOcrFailures, setSupplierPhotoOcrFailures] = useState(0);
  const [supplierPhotoOcrNotice, setSupplierPhotoOcrNotice] = useState<string | null>(null);
  const [supplierNameCleanupBusy, setSupplierNameCleanupBusy] = useState(false);
  const [supplierNameCleanupNotice, setSupplierNameCleanupNotice] = useState<string | null>(null);
  const supplierPhotoOcrRun = useRef(0);
  const supplierPhotoOcrRows = useRef<number[]>([]);
  const [supplierImportProductIdsByRow, setSupplierImportProductIdsByRow] = useState<Record<number, string>>({});
  const [supplierImportPageUrl, setSupplierImportPageUrl] = useState('');
  const [supplierImportIncludesTax, setSupplierImportIncludesTax] = useState<boolean | null>(null);
  const [supplierExtensionCapture, setSupplierExtensionCapture] = useState<{ origin: string; count: number; warnings: string[] } | null>(null);
  const [supplierExtensionCaptureId, setSupplierExtensionCaptureId] = useState<string | null>(null);
  const [supplierExtensionSupplierId, setSupplierExtensionSupplierId] = useState('');
  const [supplierExtensionStatus, setSupplierExtensionStatus] = useState('');
  const [supplierExtensionBusy, setSupplierExtensionBusy] = useState(false);
  const processedSupplierCaptureId = useRef<string | null>(null);
  const supplierCaptureQueryId = searchParams.get('captura');
  const [supplierImportReading, setSupplierImportReading] = useState(false);
  const [supplierImportAiStatus, setSupplierImportAiStatus] = useState<string | null>(null);
  const [supplierImportProgress, setSupplierImportProgress] = useState<{ page: number; total: number; warning: string | null } | null>(null);
  const [itemsDirty, setItemsDirty] = useState(false);
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const [pdfPreview, setPdfPreview] = useState<{ url: string; fileName: string } | null>(null);
  const [pdfExportOpen, setPdfExportOpen] = useState(false);
  const [pdfExportScope, setPdfExportScope] = useState<'full' | 'filtered' | 'selected'>('filtered');
  const [pdfExportFormat, setPdfExportFormat] = useState<'compact' | 'photos'>('compact');
  const [pdfExportGrouped, setPdfExportGrouped] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !ownerUid) return;
    let cancelled = false;
    setSupplierCategoryMappingsLoaded(false);
    void loadSupplierCategoryMappings(ownerUid).then(mappings => {
      if (!cancelled) setSupplierCategoryMappings(mappings);
    }).catch(() => {
      if (!cancelled) setSupplierImportAiStatus('No pudimos cargar los mapeos de categorías guardados. Podés elegirlos manualmente.');
    }).finally(() => {
      if (!cancelled) setSupplierCategoryMappingsLoaded(true);
    });
    return () => { cancelled = true; };
  }, [isOpen, ownerUid]);

  useEffect(() => {
    if (!editingSupplierId || !supplierCategoryMappingsLoaded || !supplierImportRows.length || !categories.length) return;
    const mappedRows = supplierImportRows.map(row => {
      if (row.targetCategoryId && categories.some(category => category.id === row.targetCategoryId)) return row;
      const remembered = supplierCategoryMappings.get(supplierCategoryMappingKey(editingSupplierId, row.category));
      const suggestion = suggestSupplierCategoryId(row.name, row.category, categories, remembered);
      return suggestion ? { ...row, targetCategoryId: suggestion } : row;
    });
    if (mappedRows.some((row, index) => row.targetCategoryId !== supplierImportRows[index]?.targetCategoryId)) {
      setSupplierImportRows(mappedRows);
    }

    const ambiguousRows = mappedRows.filter(row => !row.targetCategoryId
      && !suggestSupplierCategoryId(row.name, row.category, categories, supplierCategoryMappings.get(supplierCategoryMappingKey(editingSupplierId, row.category))));
    const sourceKeys = [...new Set(ambiguousRows.map(row => normalizeSupplierCategoryKey(row.category)).filter(Boolean))].sort();
    if (sourceKeys.length === 0) return;
    const requestKey = `${editingSupplierId}:${sourceKeys.join('|')}`;
    if (supplierCategoryAiRequestKey.current === requestKey) return;
    supplierCategoryAiRequestKey.current = requestKey;
    let cancelled = false;
    void (async () => {
      try {
        setSupplierImportAiStatus('Buscando una categoría sugerida para las categorías nuevas…');
        const job = await createAIJob(
          buildSupplierCategorySuggestionPrompt(ambiguousRows, categories),
          'codex',
          crypto.randomUUID(),
          { includeBusinessContext: false, includeProjectContext: false, modelId: 'gpt-6-luna', reasoningEffort: 'low' },
        );
        const deadline = Date.now() + 120_000;
        let current = job;
        while ((current.status === 'pending' || current.status === 'processing') && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 1_500));
          current = await getAIJob(job.id);
        }
        if (current.status !== 'completed' || !current.output) throw new Error(current.error || 'La central de IA no respondió a tiempo.');
        const suggestions = parseSupplierCategoryAiOutput(current.output, categories);
        if (cancelled) return;
        setSupplierImportRows(rows => rows.map(row => row.targetCategoryId ? row : {
          ...row,
          targetCategoryId: suggestions[normalizeSupplierCategoryKey(row.category)] ?? '',
        }));
        setSupplierImportAiStatus(Object.keys(suggestions).length
          ? `La IA propuso categorías para ${Object.keys(suggestions).length} categorías del proveedor. Revisalas antes de importar.`
          : 'La IA no encontró una coincidencia clara. Elegí la categoría propia en cada fila.');
      } catch {
        if (!cancelled) setSupplierImportAiStatus('No pudimos sugerir algunas categorías. Podés elegirlas manualmente o importar sin categoría.');
      }
    })();
    return () => { cancelled = true; };
  }, [categories, editingSupplierId, supplierCategoryMappings, supplierCategoryMappingsLoaded, supplierImportRows]);

  useEffect(() => {
    if (!isOpen || displayMode !== 'page' || searchParams.get('importar') !== 'extension'
      || !supplierCaptureQueryId || processedSupplierCaptureId.current === supplierCaptureQueryId) return;
    let cancelled = false;
    setSupplierExtensionBusy(true);
    setSupplierExtensionStatus('Recibiendo productos desde la extensión…');
    setError(null);
    setPageTab('providers');
    void receiveSupplierExtensionCapture(
      supplierCaptureQueryId,
      requestSupplierCaptureChunk,
    ).then(capture => {
      if (cancelled) return;
      processedSupplierCaptureId.current = supplierCaptureQueryId;
      setSupplierImportRows(capture.rows);
      setSupplierImportCurrency(new Set(capture.items.map(item => item.currency)).size === 1 ? capture.items[0]?.currency ?? null : null);
      setSupplierImportFileName(new URL(capture.origin).hostname);
      setSupplierImportPageUrl(capture.origin);
      setSupplierImportSourceType('extension');
      setSupplierImportOnlyPhotos(true);
      setSupplierImportPhotoFiles({});
      setSupplierImportPhotoFailedRows([]);
      setSupplierImportIncludesTax(null);
      setSupplierImportRateNotice(null);
      setSupplierImportStep(2);
      setSupplierExtensionCapture({ origin: capture.origin, count: capture.items.length, warnings: capture.warnings });
      setSupplierExtensionCaptureId(supplierCaptureQueryId);
      setSupplierExtensionStatus('Elegí un proveedor o crealo con el nombre del sitio. Todavía no se guardó ningún producto.');
      const next = new URLSearchParams(searchParams);
      next.delete('importar');
      next.delete('captura');
      setSearchParams(next, { replace: true });
    }).catch(captureError => {
      if (!cancelled) setSupplierExtensionStatus(captureError instanceof Error ? captureError.message : 'No se pudo recibir la captura.');
    }).finally(() => {
      if (!cancelled) setSupplierExtensionBusy(false);
    });
    return () => { cancelled = true; };
  }, [displayMode, isOpen, searchParams, setSearchParams, supplierCaptureQueryId]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        let loaded = await loadResellerPriceList(ownerUid);
        if (!loaded.list) {
          if (!canWrite) {
            throw new Error('La lista todavía no fue creada por un usuario con permiso de edición.');
          }
          await ensureResellerPriceList(20);
          loaded = await loadResellerPriceList(ownerUid);
        }
        if (!loaded.list) throw new Error('No se pudo crear la lista de revendedores.');
        const [loadedSupplierLists, loadedSuppliers, loadedCatalogConfigs] = await Promise.all([
          loadResellerSupplierLists(loaded.list.id),
          db.list<Supplier>('suppliers', ownerUid),
          db.list<CatalogConfig>('catalog_configs', ownerUid),
        ]);
        const supplierListIds = loadedSupplierLists.map(supplierList => supplierList.id);
        const supplierPricingRows = await loadResellerSupplierListPricing(supplierListIds);
        const pricingSummaryRows = new Map<string, { margins: number[]; lastImportedAt: string | null }>();
        for (const row of supplierPricingRows ?? []) {
          const supplierListId = String(row.supplier_list_id);
          const summary = pricingSummaryRows.get(supplierListId) ?? { margins: [], lastImportedAt: null };
          const margin = Number(row.margin_percent);
          if (Number.isFinite(margin)) summary.margins.push(margin);
          const updatedAt = typeof row.updated_at === 'string' ? row.updated_at : null;
          if (updatedAt && (!summary.lastImportedAt || updatedAt > summary.lastImportedAt)) summary.lastImportedAt = updatedAt;
          pricingSummaryRows.set(supplierListId, summary);
        }
        const nextPricingSummaries = Object.fromEntries(Array.from(pricingSummaryRows, ([supplierListId, summary]) => [
          supplierListId,
          {
            averageMarginPercent: summary.margins.length
              ? summary.margins.reduce((total, margin) => total + margin, 0) / summary.margins.length
              : null,
            lastImportedAt: summary.lastImportedAt,
          },
        ]));
        if (cancelled) return;
        const loadedMarginRules = normalizeResellerMarginRules(loaded.list.marginRules);
        savedMarginRulesSnapshot.current = JSON.stringify(loadedMarginRules);
        savedSettingsSnapshot.current = {
          publicEnabled: loaded.list.publicEnabled,
          discount: loaded.list.defaultDiscountPercent,
          buyingPolicy: loaded.list.buyingPolicy ?? DEFAULT_RESELLER_BUYING_POLICY,
          minimumRule: loaded.list.minimumRule,
          minimumOrderAmount: loaded.list.minimumOrderAmount,
          minimumOrderQuantity: loaded.list.minimumOrderQuantity,
          minimumProfitMarginPercent: loaded.list.minimumProfitMarginPercent,
          targetResellerDiscountPercent: loaded.list.targetResellerDiscountPercent,
        };
        setList(loaded.list);
        setDiscount(loaded.list.defaultDiscountPercent);
        setBuyingPolicy(loaded.list.buyingPolicy ?? DEFAULT_RESELLER_BUYING_POLICY);
        setPublicEnabled(loaded.list.publicEnabled);
        setMinimumRule(loaded.list.minimumRule);
        setMinimumOrderAmount(loaded.list.minimumOrderAmount);
        setMinimumOrderQuantity(loaded.list.minimumOrderQuantity);
        setMinimumProfitMarginPercent(loaded.list.minimumProfitMarginPercent);
        setTargetResellerDiscountPercent(loaded.list.targetResellerDiscountPercent);
        setMarginRules(loadedMarginRules);
        setMarginRulesSaveStatus('saved');
        setAdvisorFilter('all');
        setMarginFilter('all');
        setSettingsExpanded(false);
        const loadedCatalogConfig = loadedCatalogConfigs[0] ?? null;
        setCatalogConfig(loadedCatalogConfig);
        const savedCategorySettings = loadedCatalogConfig?.resellerCategorySettings;
        setResellerCategorySettings({
          mode: savedCategorySettings?.mode === 'categories' ? 'categories' : 'all',
          categoryIds: Array.from(new Set((savedCategorySettings?.categoryIds ?? []).filter(id => categories.some(category => category.id === id)))),
          showOtherProducts: savedCategorySettings?.showOtherProducts !== false,
        });
        setCatalogCategorySaveStatus('saved');
        setItems(loaded.items.sort((a, b) => a.sortOrder - b.sortOrder));
        setSupplierLists(loadedSupplierLists);
        setSupplierPricingSummaries(nextPricingSummaries);
        setSuppliers(loadedSuppliers.sort((a, b) => a.name.localeCompare(b.name)));
        setEditingSupplierId(null);
        setSupplierDraftProductIds([]);
        setSupplierProductSearch('');
        setItemsDirty(false);
        setSettingsSaveStatus('saved');
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : 'No se pudo cargar la lista.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [canWrite, isOpen, ownerUid]);

  useEffect(() => {
    if (displayMode !== 'page') return;
    setPageTab(current => {
      if (location.pathname === '/super-ofertas') return 'super-offers';
      return current === 'super-offers' ? 'summary' : current;
    });
  }, [displayMode, location.pathname]);

  useEffect(() => {
    if (!pdfExportOpen || displayMode !== 'page' || pageTab !== 'prices') return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById('reseller-pdf-export-options')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [displayMode, pageTab, pdfExportOpen]);

  const saveResellerCatalogSettings = async () => {
    if (!catalogConfig || !canWrite) return;
    setCatalogCategorySaveStatus('saving');
    try {
      await db.update<CatalogConfig>('catalog_configs', catalogConfig.id, { resellerCategorySettings });
      setCatalogConfig(current => current ? { ...current, resellerCategorySettings: { ...resellerCategorySettings, categoryIds: [...resellerCategorySettings.categoryIds] } } : current);
      setCatalogCategorySaveStatus('saved');
      showToast('Organización del catálogo guardada.', 'success');
    } catch {
      setCatalogCategorySaveStatus('error');
      showToast('No se pudo guardar la organización del catálogo.', 'error');
    }
  };

  const persistSettings = useCallback(async (snapshot: ResellerSettingsSnapshot) => {
    if (!list || !canWrite) return;
    if (settingsSaveInProgress.current) {
      queuedSettingsSave.current = snapshot;
      return;
    }
    if (sameResellerSettings(savedSettingsSnapshot.current, snapshot)) return;
    settingsSaveInProgress.current = true;
    setSettingsSaveStatus('saving');
    let saved = false;
    try {
      await configureResellerPriceList({
        listId: list.id,
        publicEnabled: snapshot.publicEnabled,
        accessCode: '',
        minimumRule: snapshot.minimumRule,
        minimumOrderAmount: snapshot.minimumOrderAmount,
        minimumOrderQuantity: snapshot.minimumOrderQuantity,
      });
      await configureResellerPricingAdvisor({
        listId: list.id,
        minimumProfitMarginPercent: snapshot.minimumProfitMarginPercent,
        targetResellerDiscountPercent: snapshot.targetResellerDiscountPercent,
      });
      await saveResellerBuyingPolicy(list.id, snapshot.buyingPolicy);
      await db.update<PriceList>('price_lists', list.id, { defaultDiscountPercent: snapshot.discount });
      savedSettingsSnapshot.current = snapshot;
      setList(current => current ? {
        ...current,
        publicEnabled: snapshot.publicEnabled,
        defaultDiscountPercent: snapshot.discount,
        buyingPolicy: snapshot.buyingPolicy,
        minimumRule: snapshot.minimumRule,
        minimumOrderAmount: snapshot.minimumOrderAmount,
        minimumOrderQuantity: snapshot.minimumOrderQuantity,
        minimumProfitMarginPercent: snapshot.minimumProfitMarginPercent,
        targetResellerDiscountPercent: snapshot.targetResellerDiscountPercent,
      } : current);
      setSettingsSaveStatus('saved');
      saved = true;
    } catch {
      setSettingsSaveStatus('error');
      showToast('No se pudieron guardar los ajustes. Revisá tu conexión e intentá de nuevo.', 'error');
    } finally {
      settingsSaveInProgress.current = false;
      const queued = queuedSettingsSave.current;
      queuedSettingsSave.current = null;
      if (queued && !sameResellerSettings(savedSettingsSnapshot.current, queued)) {
        void persistSettings(queued);
      } else if (saved && !sameResellerSettings(savedSettingsSnapshot.current, currentSettingsSnapshot.current)) {
        void persistSettings(currentSettingsSnapshot.current);
      }
    }
  }, [canWrite, list]);

  useEffect(() => {
    if (!list || !canWrite || sameResellerSettings(savedSettingsSnapshot.current, settingsSnapshot)) return;
    const timer = window.setTimeout(() => void persistSettings(settingsSnapshot), 500);
    return () => window.clearTimeout(timer);
  }, [canWrite, list, persistSettings, settingsSnapshot]);

  useEffect(() => {
    if (!list || !canWrite || savedMarginRulesSnapshot.current === JSON.stringify(marginRules)) return;
    if (validateResellerMarginRules(marginRules)) {
      setMarginRulesSaveStatus('error');
      return;
    }
    setMarginRulesSaveStatus('saving');
    const timer = window.setTimeout(() => {
      void saveResellerMarginRules(list.id, marginRules).then(saved => {
        savedMarginRulesSnapshot.current = JSON.stringify(marginRules);
        setList(saved);
        setMarginRulesSaveStatus('saved');
      }).catch(() => {
        setMarginRulesSaveStatus('error');
        showToast('No se pudieron guardar las reglas de ganancia. Revisá tu conexión e intentá de nuevo.', 'error');
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [canWrite, list, marginRules]);

  useEffect(() => () => {
    if (pdfPreview) URL.revokeObjectURL(pdfPreview.url);
  }, [pdfPreview]);

  useEffect(() => {
    if (!bulkUndo) return;
    const timeout = window.setTimeout(() => setBulkUndo(null), 8_000);
    return () => window.clearTimeout(timeout);
  }, [bulkUndo]);

  const itemByProductId = useMemo(
    () => new Map(items.map((item) => [item.productId, item])),
    [items],
  );
  const searchMatchedProducts = useMemo(() => {
    const normalized = search.trim().toLocaleLowerCase('es-AR');
    if (!normalized) return products;
    return products.filter((product) => (
      product.name.toLocaleLowerCase('es-AR').includes(normalized)
      || product.category.toLocaleLowerCase('es-AR').includes(normalized)
      || (product.barcode ?? '').toLocaleLowerCase('es-AR').includes(normalized)
      || ['sku', 'model', 'modelo', 'variant', 'variante', 'code', 'codigo'].some(key => String(product.customFields?.[key] ?? '').toLocaleLowerCase('es-AR').includes(normalized))
    ));
  }, [products, search]);

  const pricingAdviceByProductId = useMemo(() => {
    const productById = new Map(products.map((product) => [product.id, product]));
    return new Map(items.flatMap((item) => {
      const product = productById.get(item.productId);
      if (!product) return [];
      const economics = getResellerProductEconomics(product, holdings, holdingsEnabled);
      const advice = getResellerPricingAdvice({
        retailPrice: product.salePrice,
        purchaseCost: economics.purchaseCost ?? 0,
        currentResellerPrice: resolvePriceListPrice(product.salePrice, discount, item),
        minimumOwnerMarginPercent: minimumProfitMarginPercent,
        targetResellerDiscountPercent,
      });
      return [[product.id, advice] as const];
    }));
  }, [discount, holdings, holdingsEnabled, items, minimumProfitMarginPercent, products, targetResellerDiscountPercent]);

  const marginSuggestionsByProductId = useMemo(() => {
    const productById = new Map(products.map(product => [product.id, product]));
    return new Map(items.flatMap(item => {
      const product = productById.get(item.productId);
      if (!product) return [];
      const cost = getResellerProductEconomics(product, holdings, holdingsEnabled).purchaseCost;
      if (cost === null || cost <= 0) return [];
      const suggestion = calculateResellerMarginSuggestion(marginRules, { cost, productId: product.id, category: product.category });
      const currentResellerPrice = resolvePriceListPrice(product.salePrice, discount, item);
      return [[product.id, {
        cost,
        currentResellerPrice,
        currentProfit: currentResellerPrice - cost,
        targetProfit: suggestion.targetProfit,
        suggestedResellerPrice: suggestion.suggestedResellerPrice,
        low: currentResellerPrice - cost < suggestion.targetProfit,
      }] as const];
    }));
  }, [discount, holdings, holdingsEnabled, items, marginRules, products]);

  const adviceSummary = useMemo(() => {
    const values = Array.from(pricingAdviceByProductId.values());
    return {
      balanced: values.filter((advice) => advice.status === 'balanced').length,
      review: values.filter((advice) => ['low_margin', 'not_competitive'].includes(advice.status)).length,
      critical: values.filter((advice) => advice.status === 'loss').length,
      missing: values.filter((advice) => advice.status === 'missing_cost').length,
    };
  }, [pricingAdviceByProductId]);

  const visibleProducts = useMemo(() => (
    searchMatchedProducts.filter(product => {
      if (!matchesResellerPricingAdviceFilter(pricingAdviceByProductId.get(product.id)?.status, advisorFilter)) return false;
      if (marginFilter === 'low' && marginSuggestionsByProductId.get(product.id)?.low !== true) return false;
      const productCategory = categories.find(category => category.id === product.categoryId);
      if (categoryFilter === 'uncategorized' && productCategory) return false;
      if (categoryFilter !== 'all' && categoryFilter !== 'uncategorized' && product.categoryId !== categoryFilter) return false;
      if (withoutPhotoFilter && (product.images?.some(Boolean) || product.imageUrl)) return false;
      if (uncategorizedFilter && productCategory) return false;
      const item = itemByProductId.get(product.id);
      const resellerPrice = resolvePriceListPrice(product.salePrice, discount, item ?? { pricingMode: 'default', discountPercent: null, fixedPrice: null });
      const minPrice = priceMinFilter.trim() ? Number(priceMinFilter) : null;
      const maxPrice = priceMaxFilter.trim() ? Number(priceMaxFilter) : null;
      if (minPrice !== null && Number.isFinite(minPrice) && resellerPrice < minPrice) return false;
      if (maxPrice !== null && Number.isFinite(maxPrice) && resellerPrice > maxPrice) return false;
      const economics = getResellerProductEconomics(product, holdings, holdingsEnabled);
      const unitProfit = economics.purchaseCost === null ? null : resellerPrice - economics.purchaseCost;
      const marginPercent = resellerPrice > 0 && unitProfit !== null ? unitProfit / resellerPrice * 100 : null;
      const profitMin = profitMinFilter.trim() ? Number(profitMinFilter) : null;
      const profitMax = profitMaxFilter.trim() ? Number(profitMaxFilter) : null;
      const marginMin = marginMinFilter.trim() ? Number(marginMinFilter) : null;
      const marginMax = marginMaxFilter.trim() ? Number(marginMaxFilter) : null;
      if (profitMin !== null && Number.isFinite(profitMin) && (unitProfit === null || unitProfit < profitMin)) return false;
      if (profitMax !== null && Number.isFinite(profitMax) && (unitProfit === null || unitProfit > profitMax)) return false;
      if (marginMin !== null && Number.isFinite(marginMin) && (marginPercent === null || marginPercent < marginMin)) return false;
      if (marginMax !== null && Number.isFinite(marginMax) && (marginPercent === null || marginPercent > marginMax)) return false;
      if (availabilityFilter === 'in_stock' && (item?.availability === 'on_order' || product.stock <= 0)) return false;
      if (availabilityFilter === 'on_order' && item?.availability !== 'on_order') return false;
      if (availabilityFilter === 'out_of_stock' && (item?.availability === 'on_order' || product.stock > 0)) return false;
      return true;
    })
  ), [advisorFilter, availabilityFilter, categories, categoryFilter, discount, holdings, holdingsEnabled, itemByProductId, marginFilter, marginMaxFilter, marginMinFilter, marginSuggestionsByProductId, priceMaxFilter, priceMinFilter, profitMaxFilter, profitMinFilter, pricingAdviceByProductId, searchMatchedProducts, uncategorizedFilter, withoutPhotoFilter]);

  useEffect(() => {
    if (!isOpen || supplierLists.length === 0) {
      setSupplierRounds([]);
      return;
    }
    let cancelled = false;
    void Promise.all(supplierLists.map(supplierList => loadResellerSupplierRounds(supplierList.id).catch(() => [])))
      .then(roundLists => { if (!cancelled) setSupplierRounds(roundLists.flat()); });
    return () => { cancelled = true; };
  }, [isOpen, supplierLists]);

  const supplierListBySupplierId = useMemo(
    () => new Map(supplierLists.map((supplierList) => [supplierList.supplierId, supplierList])),
    [supplierLists],
  );
  const openSupplierRoundCount = supplierRounds.filter(round => round.status === 'open' && Date.parse(round.closesAt) > Date.now()).length;
  const pendingSupplierPayments = supplierRounds.flatMap(round => round.orders).filter(order => !order.paidAt);
  const pendingSupplierPaymentTotal = pendingSupplierPayments.reduce((total, order) => total + order.resellerTotal, 0);
  const supplierNameByListId = useMemo(() => {
    const supplierNameById = new Map(suppliers.map((supplier) => [supplier.id, supplier.name]));
    return new Map(supplierLists.map((supplierList) => [
      supplierList.id,
      supplierNameById.get(supplierList.supplierId) ?? 'Proveedor',
    ]));
  }, [supplierLists, suppliers]);
  const supplierListByProductId = useMemo(() => {
    const result = new Map<string, ResellerSupplierList>();
    for (const supplierList of supplierLists) {
      for (const productId of supplierList.productIds) result.set(productId, supplierList);
    }
    return result;
  }, [supplierLists]);
  const supplierCategoryReviewGroups = useMemo<SupplierCategoryReviewGroup[]>(() => buildSupplierCategoryReviewGroups(
    products,
    supplierLists,
    suppliers,
    categories,
    supplierCategoryMappings,
  ), [categories, products, supplierCategoryMappings, supplierLists, suppliers]);
  const resellerVisibleProducts = useMemo(() => visibleProducts.filter(product => {
    const included = itemByProductId.has(product.id);
    if (priceListInclusionFilter === 'included' && !included) return false;
    if (priceListInclusionFilter === 'excluded' && included) return false;
    if (productListSourceFilter === 'all') return true;
    const supplierListId = itemByProductId.get(product.id)?.supplierListId ?? supplierListByProductId.get(product.id)?.id;
    return productListSourceFilter === 'stock' ? !supplierListId : supplierListId === productListSourceFilter;
  }), [itemByProductId, priceListInclusionFilter, productListSourceFilter, supplierListByProductId, visibleProducts]);
  const priceProductPageCount = Math.max(1, Math.ceil(resellerVisibleProducts.length / PRICE_LIST_PAGE_SIZE));
  const visiblePricePageProducts = useMemo(() => (
    resellerVisibleProducts.slice(priceProductPage * PRICE_LIST_PAGE_SIZE, (priceProductPage + 1) * PRICE_LIST_PAGE_SIZE)
  ), [priceProductPage, resellerVisibleProducts]);
  const selectedPageCount = visiblePricePageProducts.filter(product => selectedPriceProductIds.has(product.id)).length;
  const allPricePageSelected = visiblePricePageProducts.length > 0 && selectedPageCount === visiblePricePageProducts.length;
  const selectedPriceProducts = resellerVisibleProducts.filter(product => selectedPriceProductIds.has(product.id));
  const exportableFilteredCount = resellerVisibleProducts.filter(product => itemByProductId.has(product.id)).length;
  const exportableSelectedCount = selectedPriceProducts.filter(product => itemByProductId.has(product.id)).length;
  const pdfExportProductCount = pdfExportScope === 'full' ? items.length : pdfExportScope === 'filtered' ? exportableFilteredCount : exportableSelectedCount;
  const selectedProductIds = selectedPriceProducts.map(product => product.id);
  const selectedMarginApplyIds = selectedProductIds.filter(productId => marginSuggestionsByProductId.has(productId));
  const lowMarginProductCount = Array.from(marginSuggestionsByProductId.values()).filter(suggestion => suggestion.low).length;
  const marginRulesImpact = useMemo(() => {
    const suggestions = Array.from(marginSuggestionsByProductId.values());
    return {
      increaseCount: suggestions.filter(suggestion => suggestion.suggestedResellerPrice > suggestion.currentResellerPrice).length,
      decreaseCount: suggestions.filter(suggestion => suggestion.suggestedResellerPrice < suggestion.currentResellerPrice).length,
      averageProfit: suggestions.length
        ? suggestions.reduce((sum, suggestion) => sum + suggestion.targetProfit, 0) / suggestions.length
        : null,
    };
  }, [marginSuggestionsByProductId]);
  const marginSimulatorProducts = useMemo(() => {
    const eligible = products.flatMap(product => {
      const cost = getResellerProductEconomics(product, holdings, holdingsEnabled).purchaseCost;
      if (cost === null || cost <= 0) return [];
      const item = itemByProductId.get(product.id);
      return [{
        id: product.id,
        name: product.name,
        category: product.category,
        cost,
        retailPrice: product.salePrice,
        currentResellerPrice: resolvePriceListPrice(product.salePrice, discount, item ?? { pricingMode: 'default', discountPercent: null, fixedPrice: null }),
      } satisfies MarginSimulatorProduct];
    });
    return selectMarginSimulatorProducts(eligible, 6);
  }, [discount, holdings, holdingsEnabled, itemByProductId, products]);
  const editingPriceProduct = editingPriceProductId
    ? products.find(product => product.id === editingPriceProductId) ?? null
    : null;
  const editingPriceItem = editingPriceProduct ? itemByProductId.get(editingPriceProduct.id) ?? null : null;
  const editingPriceEconomics = editingPriceProduct
    ? getResellerProductEconomics(editingPriceProduct, holdings, holdingsEnabled)
    : null;
  const editingResellerPrice = editingPriceProduct
    ? resolvePriceListPrice(editingPriceProduct.salePrice, discount, editingPriceItem ?? { pricingMode: 'default', discountPercent: null, fixedPrice: null })
    : 0;
  const addableProductIds = useMemo(() => new Set(products.filter(product => {
    const supplierList = supplierListByProductId.get(product.id);
    return !supplierList || supplierList.enabled;
  }).map(product => product.id)), [products, supplierListByProductId]);
  const sourceStockProducts = productListSourceFilter === 'stock'
    ? resellerVisibleProducts.filter(product => !supplierListByProductId.has(product.id))
    : [];
  const stockShortcutRemoveIds = getBulkActionProductIds('remove', sourceStockProducts.map(product => product.id), items);
  const stockShortcutAddIds = getBulkActionProductIds('add', sourceStockProducts.map(product => product.id), items, addableProductIds);
  const selectedRemoveIds = getBulkActionProductIds('remove', selectedProductIds, items);
  const selectedAddIds = getBulkActionProductIds('add', selectedProductIds, items, addableProductIds);
  const selectedAvailableIds = getBulkActionProductIds('in_stock', selectedProductIds, items);
  const selectedOnOrderIds = getBulkActionProductIds('on_order', selectedProductIds, items);

  useEffect(() => {
    if (selectedPriceProducts.length === 0) setBulkActionsMenuOpen(false);
  }, [selectedPriceProducts.length]);

  useEffect(() => {
    setPriceProductPage(page => Math.min(page, priceProductPageCount - 1));
  }, [priceProductPageCount]);

  useEffect(() => {
    if (pricePageSelectAllRef.current) {
      pricePageSelectAllRef.current.indeterminate = selectedPageCount > 0 && !allPricePageSelected;
    }
  }, [allPricePageSelected, selectedPageCount]);

  useEffect(() => {
    const visibleIds = new Set(resellerVisibleProducts.map(product => product.id));
    setSelectedPriceProductIds(current => {
      const next = new Set(Array.from(current).filter(id => visibleIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [resellerVisibleProducts]);
  const supplierDraftProducts = useMemo(() => {
    const normalized = supplierProductSearch.trim().toLocaleLowerCase('es-AR');
    if (!normalized) return products;
    return products.filter((product) => (
      product.name.toLocaleLowerCase('es-AR').includes(normalized)
      || product.category.toLocaleLowerCase('es-AR').includes(normalized)
    ));
  }, [products, supplierProductSearch]);
  const visibleSuppliers = useMemo(() => (
    suppliers.filter((supplier) => supplier.isActive || supplierListBySupplierId.has(supplier.id))
  ), [supplierListBySupplierId, suppliers]);

  const updateItem = (productId: string, updates: Partial<PriceListItem>) => {
    setItemsDirty(true);
    setItems((current) => current.map((item) => (
      item.productId === productId ? { ...item, ...updates } : item
    )));
  };

  const toggleProduct = (product: Product) => {
    if (!list || !canWrite) return;
    setItemsDirty(true);
    setItems((current) => {
      const exists = current.some((item) => item.productId === product.id);
      if (exists) return current.filter((item) => item.productId !== product.id);
      return [...current, buildDraftItem(product, list, current.length)];
    });
  };

  const requestBulkConfirmation = (action: PriceListBulkAction, requestedIds: string[]) => {
    if (!list || !canWrite || bulkBusy) return;
    if (itemsDirty) {
      showToast('Guardá primero los cambios pendientes de la lista.', 'error');
      return;
    }
    const productIds = getBulkActionProductIds(action, requestedIds, items, addableProductIds);
    if (productIds.length === 0) {
      showToast('No hay productos que necesiten ese cambio.', 'info');
      return;
    }
    const productIdSet = new Set(productIds);
    const previousItems = items.filter(item => productIdSet.has(item.productId));
    setBulkError(null);
    setBulkProgress(null);
    setBulkConfirmation({ action, productIds, previousItems });
  };

  const toggleVisiblePriceSelection = () => {
    const visibleIds = visiblePricePageProducts.map(product => product.id);
    const visibleIdSet = new Set(visibleIds);
    setSelectedPriceProductIds(current => {
      const next = new Set(current);
      if (visibleIds.length > 0 && visibleIds.every(id => current.has(id))) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return new Set(Array.from(next).filter(id => id !== '' && (visibleIdSet.has(id) || current.has(id))));
    });
  };

  const writePriceListBulkBatch = async (mutation: ResellerPriceListBulkMutation) => {
    if (!list) throw new Error('Lista de revendedores no disponible.');
    let query;
    if (mutation.type === 'remove') {
      query = supabase.from('price_list_items').delete()
        .eq('user_id', ownerUid)
        .eq('price_list_id', list.id)
        .in('product_id', mutation.productIds);
    } else if (mutation.type === 'add') {
      query = supabase.from('price_list_items').upsert(
        mutation.items.map(toPriceListBulkRow),
        { onConflict: 'price_list_id,product_id', ignoreDuplicates: true },
      );
    } else if (mutation.type === 'prices') {
      query = supabase.from('price_list_items').upsert(
        mutation.items.map(toPriceListBulkRow),
        { onConflict: 'price_list_id,product_id' },
      );
    } else {
      query = supabase.from('price_list_items').update({ availability: mutation.availability })
        .eq('user_id', ownerUid)
        .eq('price_list_id', list.id)
        .in('product_id', mutation.productIds);
    }
    const { error: writeError } = await query;
    if (writeError) throw writeError;
  };

  const runPriceListBulkMutations = async (mutations: ResellerPriceListBulkMutation[]) => {
    await applyResellerPriceListBulkMutations(
      mutations,
      writePriceListBulkBatch,
      setBulkProgress,
      100,
    );
    invalidateDbCache('price_list_items');
  };

  const handleApplyBulkConfirmation = async () => {
    if (!list || !bulkConfirmation || !canWrite || bulkBusy) return;
    const { action, productIds, previousItems } = bulkConfirmation;
    const selectedProducts = products.filter(product => productIds.includes(product.id));
    let mutations: ResellerPriceListBulkMutation[];
    let undoState: PriceListBulkUndo;

    if (action === 'remove') {
      mutations = [{ type: 'remove', productIds }];
      undoState = { type: 'remove', items: previousItems };
    } else if (action === 'add') {
      let nextSortOrder = Math.max(-1, ...items.map(item => item.sortOrder)) + 1;
      const rows = selectedProducts.map(product => {
        const supplierList = supplierListByProductId.get(product.id);
        const draft = buildDraftItem(product, list, nextSortOrder++);
        return {
          ...draft,
          supplierListId: supplierList?.id ?? null,
          availability: supplierList ? 'on_order' as const : draft.availability,
        };
      });
      mutations = [{ type: 'add', items: rows }];
      undoState = { type: 'add', productIds };
    } else {
      mutations = [{ type: 'availability', productIds, availability: action }];
      undoState = { type: 'availability', items: previousItems.map(item => ({ productId: item.productId, availability: item.availability })) };
    }

    setBulkBusy(true);
    setBulkError(null);
    setBulkProgress({ completed: 0, total: productIds.length });
    try {
      await runPriceListBulkMutations(mutations);
      if (action === 'remove') {
        const removed = new Set(productIds);
        setItems(current => current.filter(item => !removed.has(item.productId)));
      } else if (action === 'add') {
        setItems(current => {
          const existing = new Set(current.map(item => item.productId));
          return [...current, ...mutations.flatMap(mutation => mutation.type === 'add'
            ? mutation.items.filter(item => !existing.has(item.productId))
            : [])];
        });
      } else {
        setItems(current => current.map(item => productIds.includes(item.productId) ? { ...item, availability: action } : item));
      }
      setItemsDirty(false);
      setSelectedPriceProductIds(new Set());
      setBulkUndo(undoState);
      setBulkConfirmation(null);
      setBulkError(null);
      showToast('Cambios guardados en la lista de revendedores.', 'success');
    } catch (bulkSaveError) {
      setBulkError(bulkSaveError instanceof Error ? bulkSaveError.message : 'No se pudieron guardar todos los cambios.');
      try {
        const refreshed = await loadResellerPriceList(ownerUid);
        setItems(refreshed.items.sort((a, b) => a.sortOrder - b.sortOrder));
      } catch {
        // Keep the current rows visible so the user can retry the same action.
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const handleUndoPriceListBulk = async () => {
    if (!list || !bulkUndo || !canWrite || bulkBusy) return;
    let mutations: ResellerPriceListBulkMutation[];
    if (bulkUndo.type === 'remove') {
      mutations = [{ type: 'add', items: bulkUndo.items }];
    } else if (bulkUndo.type === 'add') {
      mutations = [{ type: 'remove', productIds: bulkUndo.productIds }];
    } else if (bulkUndo.type === 'availability') {
      mutations = (['in_stock', 'on_order'] as const).flatMap(availability => {
        const productIds = bulkUndo.items.filter(item => item.availability === availability).map(item => item.productId);
        return productIds.length ? [{ type: 'availability' as const, productIds, availability }] : [];
      });
    } else {
      mutations = [{ type: 'prices', items: bulkUndo.items }];
    }
    setBulkBusy(true);
    setBulkProgress(null);
    try {
      await runPriceListBulkMutations(mutations);
      const refreshed = await loadResellerPriceList(ownerUid);
      setItems(refreshed.items.sort((a, b) => a.sortOrder - b.sortOrder));
      setItemsDirty(false);
      setBulkUndo(null);
      showToast('Cambios deshechos.', 'success');
    } catch {
      try {
        const refreshed = await loadResellerPriceList(ownerUid);
        setItems(refreshed.items.sort((a, b) => a.sortOrder - b.sortOrder));
      } catch {
        // Keep the undo action available for another attempt.
      }
      showToast('No se pudieron deshacer todos los cambios. Podés volver a intentar.', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const requestMarginPriceApply = (requestedIds: string[]) => {
    if (!list || !canWrite || bulkBusy || itemsDirty || marginRulesSaveStatus !== 'saved') return;
    const itemById = new Map(items.map(item => [item.productId, item]));
    const previousItems = Array.from(new Set(requestedIds)).flatMap(productId => {
      const item = itemById.get(productId);
      const suggestion = marginSuggestionsByProductId.get(productId);
      return item && suggestion ? [item] : [];
    });
    if (previousItems.length === 0) {
      showToast('No hay precios con ganancia baja para aplicar.', 'info');
      return;
    }
    const nextItems = previousItems.map(item => {
      const suggestion = marginSuggestionsByProductId.get(item.productId)!;
      return { ...item, pricingMode: 'fixed' as const, discountPercent: null, fixedPrice: suggestion.suggestedResellerPrice };
    });
    setMarginApplyError(null);
    setMarginApplyConfirmation({ previousItems, nextItems });
  };

  const handleConfirmMarginPriceApply = async () => {
    if (!list || !marginApplyConfirmation || !canWrite || bulkBusy) return;
    const { previousItems, nextItems } = marginApplyConfirmation;
    setBulkBusy(true);
    setBulkProgress({ completed: 0, total: nextItems.length });
    setMarginApplyError(null);
    try {
      await runPriceListBulkMutations([{ type: 'prices', items: nextItems }]);
      const nextById = new Map(nextItems.map(item => [item.productId, item]));
      setItems(current => current.map(item => nextById.get(item.productId) ?? item));
      setItemsDirty(false);
      setSelectedPriceProductIds(new Set());
      setBulkUndo({ type: 'prices', items: previousItems });
      setMarginApplyConfirmation(null);
      showToast('Precios sugeridos aplicados. Podés deshacer el cambio.', 'success');
    } catch {
      setMarginApplyError('No se pudieron aplicar todos los precios. Podés volver a intentar.');
    } finally {
      setBulkBusy(false);
      setBulkProgress(null);
    }
  };

  const handleSave = async () => {
    if (!list || !canWrite || saving) return;
    if (publicEnabled && !list.accessCodeConfigured) {
      setAccessCodeDialogOpen(true);
      showToast('Primero configurá un código de acceso.', 'error');
      return;
    }
    setSaving(true);
    try {
      await saveResellerPriceList(list.id, discount, items);
      const configured = await configureResellerPriceList({
        listId: list.id,
        publicEnabled,
        accessCode: '',
        minimumRule,
        minimumOrderAmount,
        minimumOrderQuantity,
      });
      const configuredAdvisor = await configureResellerPricingAdvisor({
        listId: list.id,
        minimumProfitMarginPercent,
        targetResellerDiscountPercent,
      });
      await saveResellerBuyingPolicy(list.id, buyingPolicy);
      setList({ ...configured, ...configuredAdvisor, buyingPolicy });
      setItemsDirty(false);
      savedSettingsSnapshot.current = currentSettingsSnapshot.current;
      setSettingsSaveStatus('saved');
      showToast('Lista de revendedores guardada.', 'success');
    } catch (saveError) {
      console.error('[ResellerPriceList] save error:', saveError);
      showToast(saveError instanceof Error ? saveError.message : 'No se pudo guardar la lista.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAccessCode = async () => {
    if (!list || !canWrite || savingAccessCode) return;
    const nextCode = newAccessCode.trim();
    if (nextCode.length < 6) {
      showToast('El código debe tener al menos 6 caracteres.', 'error');
      return;
    }
    if (nextCode.toLocaleLowerCase('es-AR') !== repeatedAccessCode.trim().toLocaleLowerCase('es-AR')) {
      showToast('Los códigos no coinciden.', 'error');
      return;
    }
    setSavingAccessCode(true);
    try {
      const configured = await configureResellerPriceList({
        listId: list.id,
        publicEnabled,
        accessCode: nextCode,
        minimumRule,
        minimumOrderAmount,
        minimumOrderQuantity,
      });
      setList(configured);
      setAccessCodeDialogOpen(false);
      setNewAccessCode('');
      setRepeatedAccessCode('');
      setShowAccessCode(false);
      showToast('Código actualizado. Pasáselo a tus revendedores', 'success');
    } catch {
      showToast('No se pudo actualizar el código. Revisá tu conexión e intentá de nuevo.', 'error');
    } finally {
      setSavingAccessCode(false);
    }
  };

  const handlePublicEnabledChange = (enabled: boolean) => {
    if (enabled && !list?.accessCodeConfigured) {
      setAccessCodeDialogOpen(true);
      showToast('Primero configurá un código de acceso.', 'error');
      return;
    }
    setPublicEnabled(enabled);
  };

  const reloadSupplierLists = async () => {
    if (!list) return;
    const [loaded, loadedSupplierLists] = await Promise.all([
      loadResellerPriceList(ownerUid),
      loadResellerSupplierLists(list.id),
    ]);
    setItems(loaded.items.sort((a, b) => a.sortOrder - b.sortOrder));
    setSupplierLists(loadedSupplierLists);
    setItemsDirty(false);
  };

  const openSupplierEditor = (supplierId: string) => {
    const supplierList = supplierListBySupplierId.get(supplierId);
    setPageTab('providers');
    setEditingSupplierId(supplierId);
    setSupplierDraftProductIds(supplierList?.productIds ?? []);
    setSupplierProductSearch('');
    setSupplierImportStep(supplierImportRows.length > 0 ? 2 : 1);
  };

  const toggleSupplierDraftProduct = (productId: string) => {
    setSupplierDraftProductIds((current) => (
      current.includes(productId)
        ? current.filter((id) => id !== productId)
        : [...current, productId]
    ));
  };

  const handleSaveSupplierList = async () => {
    if (!list || !editingSupplierId || !canWrite || supplierSaving) return;
    if (itemsDirty) {
      showToast('Guardá primero los cambios de productos de la lista principal.', 'error');
      return;
    }
    setSupplierSaving(true);
    try {
      await saveResellerSupplierList({
        priceListId: list.id,
        supplierId: editingSupplierId,
        productIds: supplierDraftProductIds,
      });
      await reloadSupplierLists();
      showToast('Lista del proveedor guardada.', 'success');
    } catch (supplierError) {
      console.error('[ResellerPriceList] supplier list save error:', supplierError);
      showToast(supplierError instanceof Error ? supplierError.message : 'No se pudo guardar la lista del proveedor.', 'error');
    } finally {
      setSupplierSaving(false);
    }
  };

  const handleToggleSupplierList = async (supplierList: ResellerSupplierList) => {
    if (!canWrite || supplierSaving) return;
    if (itemsDirty) {
      showToast('Guardá primero los cambios de productos de la lista principal.', 'error');
      return;
    }
    setSupplierSaving(true);
    try {
      await toggleResellerSupplierList(supplierList.id, !supplierList.enabled);
      await reloadSupplierLists();
      showToast(
        supplierList.enabled
          ? 'Lista por pedido pausada y productos ocultos.'
          : 'Lista por pedido habilitada en el catálogo.',
        'success',
      );
    } catch (supplierError) {
      console.error('[ResellerPriceList] supplier list toggle error:', supplierError);
      showToast(supplierError instanceof Error ? supplierError.message : 'No se pudo cambiar el estado de la lista.', 'error');
    } finally {
      setSupplierSaving(false);
    }
  };

  const openSupplierRemoval = async (supplierList: ResellerSupplierList, supplierName: string) => {
    setRemovalError(null);
    setRemovalTypedName('');
    setRemovalProgress(null);
    setRemovalBusy(true);
    try {
      const preview = await previewSupplierImportRemoval(supplierList.id);
      setRemovalSupplier({ listId: supplierList.id, name: supplierName });
      setRemovalPreview(preview);
    } catch (previewError) {
      showToast(previewError instanceof Error ? previewError.message : 'No se pudo revisar la importación.', 'error');
    } finally {
      setRemovalBusy(false);
    }
  };

  const closeSupplierRemoval = (force = false) => {
    if (removalBusy && !force) return;
    setRemovalSupplier(null);
    setRemovalPreview(null);
    setRemovalTypedName('');
    setRemovalProgress(null);
    setRemovalError(null);
  };

  const handleRemoveSupplierImport = async () => {
    if (!removalSupplier || !removalPreview || !canWrite || removalBusy) return;
    if (removalTypedName.trim().toLocaleLowerCase('es-AR') !== removalSupplier.name.trim().toLocaleLowerCase('es-AR')) return;
    setRemovalBusy(true);
    setRemovalError(null);
    let processed = 0;
    let total = removalPreview.products;
    setRemovalProgress({ done: 0, total });
    try {
      while (true) {
        const batch = await removeSupplierImportBatch(removalSupplier.listId, 50);
        if (batch.processed === 0 && batch.remaining > 0) {
          throw new Error('La tanda no avanzó. Podés reintentar sin perder el progreso anterior.');
        }
        processed += batch.processed;
        total = Math.max(total, processed + batch.remaining);
        setRemovalProgress({ done: Math.min(processed, total), total });
        if (batch.deletedProductIds.length) onProductsRemoved?.(batch.deletedProductIds);
        if (batch.deletedCategoryIds.length) onCategoriesRemoved?.(batch.deletedCategoryIds);

        const storagePaths = getSupplierImportStoragePaths(batch.storageUrls, supabaseProjectUrl);
        if (storagePaths.length) {
          const results = await Promise.allSettled(storagePaths.map(path => deleteFromStorage(path)));
          const failed = storagePaths.filter((_, index) => results[index]?.status === 'rejected');
          if (failed.length) onPendingImageCleanup?.(failed);
        }
        if (batch.remaining === 0) break;
      }
      await reloadSupplierLists();
      showToast('La importación se quitó de la lista. Los productos con movimientos se conservaron ocultos.', 'success');
      closeSupplierRemoval(true);
    } catch (removeError) {
      const message = removeError instanceof Error ? removeError.message : 'No se pudo completar la limpieza.';
      setRemovalError(`${message} El progreso ya completado se conservó; podés volver a confirmar para seguir.`);
      setRemovalTypedName('');
      try {
        const updatedPreview = await previewSupplierImportRemoval(removalSupplier.listId);
        setRemovalPreview(updatedPreview);
        setRemovalProgress({ done: 0, total: updatedPreview.products });
      } catch {
        // Keep the last confirmed preview available for retry.
      }
    } finally {
      setRemovalBusy(false);
    }
  };

  const handleSupplierImportFile = async (file?: File) => {
    if (!file) return;
    setSupplierRivaCatalogSource(null);
    if (file.size > 50 * 1024 * 1024) {
      setError('El archivo debe pesar hasta 50 MB.');
      return;
    }
    setSupplierImportReading(true);
    setError(null);
    setSupplierImportProgress(null);
    try {
      const extension = file.name.split('.').pop()?.toLocaleLowerCase('en-US');
      let rows: SupplierListDraftRow[];
      if (['xlsx', 'xls', 'csv'].includes(extension ?? '')) {
        setSupplierImportScreenshot(null);
        setSupplierImportPhotoFiles({});
        const XLSX = await import('xlsx');
        const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        if (!sheet) throw new Error('La planilla no tiene hojas para leer.');
        rows = parseSupplierListRows(XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true }) as unknown[][]);
      } else {
        setSupplierImportCurrency(null);
        setSupplierImportScreenshot(file.type.startsWith('image/') ? file : null);
        setSupplierImportPhotoFiles({});
        rows = parseSupplierListText(await extractSupplierListFileText(file, (page, total, warning) => {
          setSupplierImportProgress({ page, total, warning: warning ?? null });
        }));
      }
      if (rows.length === 0) throw new Error('No encontramos filas de productos en la planilla.');
      setSupplierImportRows(rows);
      setSupplierImportFileName(file.name);
      setSupplierImportOnlyPhotos(true);
      setSupplierImportPhotoFailures(0);
      setSupplierImportPhotoFailedRows([]);
      if (displayMode === 'page') setSupplierImportStep(2);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : 'No pudimos leer la planilla.');
    } finally {
      setSupplierImportReading(false);
    }
  };

  const continueSupplierExtensionCapture = (supplier: Supplier) => {
    if (!supplierExtensionCapture || !supplierExtensionCaptureId) return;
    setSupplierRivaCatalogSource(null);
    const captureId = supplierExtensionCaptureId;
    const supplierList = supplierListBySupplierId.get(supplier.id);
    setPageTab('providers');
    setEditingSupplierId(supplier.id);
    setSupplierDraftProductIds(supplierList?.productIds ?? []);
    setSupplierProductSearch('');
    setSupplierImportPageUrl(supplierExtensionCapture.origin);
    setSupplierImportStep(2);
    setSupplierExtensionCapture(null);
    setSupplierExtensionStatus('La captura está en revisión. No se agregó ningún producto todavía.');
    void scanSupplierImportPhotos(supplierImportRows, supplierExtensionCapture.origin, supplier, captureId);
  };

  const createSupplierFromCapture = async () => {
    if (!supplierExtensionCapture || supplierExtensionBusy) return;
    setSupplierExtensionBusy(true);
    try {
      const origin = supplierExtensionCapture.origin;
      const hostname = new URL(origin).hostname.replace(/^www\./i, '');
      const existing = suppliers.find(supplier => supplier.catalogUrl === origin);
      if (existing) {
        setSupplierExtensionSupplierId(existing.id);
        continueSupplierExtensionCapture(existing);
        return;
      }
      const { data, error: createError } = await supabase.rpc('register_supplier', {
        p_name: hostname,
        p_contact_name: null,
        p_phone: null,
        p_email: null,
        p_address: null,
        p_cuit: null,
        p_category: null,
        p_notes: null,
        p_payment_terms: null,
        p_catalog_url: origin,
        p_facebook_url: null,
        p_instagram_url: null,
      });
      if (createError || !data || typeof data !== 'object' || Array.isArray(data)) throw createError ?? new Error('No se pudo crear el proveedor.');
      const created = fromDb<Supplier>(data as Record<string, unknown>);
      invalidateDbCache('suppliers');
      setSuppliers(current => [...current.filter(supplier => supplier.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name)));
      setSupplierExtensionSupplierId(created.id);
      continueSupplierExtensionCapture(created);
    } catch (captureError) {
      setSupplierExtensionStatus(captureError instanceof Error ? captureError.message : 'No se pudo crear el proveedor.');
    } finally {
      setSupplierExtensionBusy(false);
    }
  };

  const scanSupplierImportPhotos = async (
    rows: SupplierListDraftRow[],
    supplierUrl: string,
    supplier: Supplier | undefined,
    captureId?: string,
    isRivaCatalogSource = false,
  ) => {
    const candidates = rows.flatMap(row => getSupplierImportImageUrls(row, supplierUrl, isRivaCatalogSource)
      .map(sourceUrl => ({ row, sourceUrl })));
    if (candidates.length === 0) return;
    const run = ++supplierPhotoOcrRun.current;
    const candidateRows = new Set(candidates.map(candidate => candidate.row.sourceRow));
    supplierPhotoOcrRows.current = Array.from(candidateRows);
    setSupplierImportRows(current => current.map(row => candidateRows.has(row.sourceRow)
      ? { ...row, photoBrandReview: { ...row.photoBrandReview, source: { status: 'pending', matches: [] } } }
      : row));
    setSupplierPhotoOcrProgress({ done: 0, total: candidates.length });
    setSupplierPhotoOcrFailures(0);
    setSupplierPhotoOcrNotice(null);
    let worker: Awaited<ReturnType<typeof createSupplierPhotoOcrWorker>> | undefined;
    let flagged = 0;
    let analysed = 0;
    const findings = new Map<number, { flagged: boolean; failed: boolean; matches: string[] }>();
    try {
      worker = await withSupplierPhotoTimeout(
        createSupplierPhotoOcrWorker,
        SUPPLIER_PHOTO_TIMEOUT_MS.worker,
        'worker',
      );
      const failures = await processSupplierPhotoBatch(candidates, async candidate => {
        if (supplierPhotoOcrRun.current !== run) return;
        let file: File;
        if (isRivaCatalogSource) {
          file = await withSupplierPhotoTimeout(
            () => fetchRivaCatalogImage(candidate.sourceUrl),
            SUPPLIER_PHOTO_TIMEOUT_MS.catalogDownload,
            'catalogDownload',
          );
        } else {
          if (captureId) {
            file = await withSupplierPhotoTimeout(
              () => fetchSupplierCapturePhotoWithFallback(captureId, candidate.sourceUrl, supplierUrl, SUPPLIER_PHOTO_TIMEOUT_MS.extensionResponse),
              SUPPLIER_CAPTURE_PHOTO_TIMEOUT_MS,
              'catalogDownload',
            );
            setSupplierImportPhotoFiles(current => ({ ...current, [candidate.row.sourceRow]: file }));
          } else {
            file = await withSupplierPhotoTimeout(
              () => fetchSupplierCatalogImage(candidate.sourceUrl, supplierUrl),
              SUPPLIER_PHOTO_TIMEOUT_MS.catalogDownload,
              'catalogDownload',
            );
          }
        }
        if (supplierPhotoOcrRun.current !== run) return;
        if (!file) throw new Error('No se pudo leer la foto.');
        const detection = await withSupplierPhotoTimeout(
          () => inspectSupplierPhotoBrand(file, supplierPhotoIndicators(supplier, supplierUrl), worker!),
          SUPPLIER_PHOTO_TIMEOUT_MS.recognition,
          'recognition',
        );
        if (supplierPhotoOcrRun.current !== run) return;
        const rowResult = findings.get(candidate.row.sourceRow) ?? { flagged: false, failed: false, matches: [] };
        rowResult.flagged ||= detection.flagged;
        rowResult.matches = Array.from(new Set([...rowResult.matches, ...detection.matches]));
        findings.set(candidate.row.sourceRow, rowResult);
        if (detection.flagged) flagged++;
        analysed++;
        if (analysed % 5 === 0) await yieldToBrowser();
      }, (done, total) => {
        if (supplierPhotoOcrRun.current === run) setSupplierPhotoOcrProgress({ done, total });
      }, candidate => {
        const rowResult = findings.get(candidate.row.sourceRow) ?? { flagged: false, failed: false, matches: [] };
        rowResult.failed = true;
        findings.set(candidate.row.sourceRow, rowResult);
      });
      if (supplierPhotoOcrRun.current !== run) return;
      setSupplierImportRows(current => current.map(row => {
        if (!candidateRows.has(row.sourceRow)) return row;
        const result = findings.get(row.sourceRow) ?? { flagged: false, failed: true, matches: [] };
        const status = result.flagged ? 'flagged' : result.failed ? 'failed' : 'clear';
        return {
          ...row,
          photoBrandReview: {
            ...row.photoBrandReview,
            source: { status, matches: result.matches },
          },
        };
      }));
      setSupplierPhotoOcrFailures(failures);
      const clear = Math.max(0, analysed - flagged);
      setSupplierPhotoOcrNotice(`Revisamos ${candidates.length} fotos: ${clear} sin marcas, ${flagged} marcadas y ${failures} no se pudieron revisar.`);
    } catch {
      if (supplierPhotoOcrRun.current === run) {
        setSupplierImportRows(current => current.map(row => candidateRows.has(row.sourceRow)
          ? { ...row, photoBrandReview: { ...row.photoBrandReview, source: { status: 'failed', matches: [] } } }
          : row));
        setSupplierPhotoOcrFailures(candidates.length);
        setSupplierPhotoOcrProgress({ done: candidates.length, total: candidates.length });
        setSupplierPhotoOcrNotice(`Revisamos ${candidates.length} fotos: 0 sin marcas, 0 marcadas y ${candidates.length} no se pudieron revisar.`);
      }
    } finally {
      if (worker) {
        await withSupplierPhotoTimeout(
          () => worker!.terminate(),
          SUPPLIER_PHOTO_TIMEOUT_MS.terminate,
          'terminate',
        ).catch(() => undefined);
      }
      if (supplierPhotoOcrRun.current === run) {
        supplierPhotoOcrRows.current = [];
        setSupplierPhotoOcrProgress(null);
      }
    }
  };

  const scanReplacementPhoto = async (
    sourceRow: number,
    file: File,
    supplierUrl: string,
    supplier: Supplier | undefined,
  ) => {
    setSupplierImportRows(current => current.map(row => row.sourceRow === sourceRow
      ? { ...row, photoBrandReview: { ...row.photoBrandReview, replacement: { status: 'pending', matches: [] } } }
      : row));
    let worker: Awaited<ReturnType<typeof createSupplierPhotoOcrWorker>> | undefined;
    try {
      worker = await withSupplierPhotoTimeout(
        createSupplierPhotoOcrWorker,
        SUPPLIER_PHOTO_TIMEOUT_MS.worker,
        'worker',
      );
      const detection = await withSupplierPhotoTimeout(
        () => inspectSupplierPhotoBrand(file, supplierPhotoIndicators(supplier, supplierUrl), worker!),
        SUPPLIER_PHOTO_TIMEOUT_MS.recognition,
        'recognition',
      );
      setSupplierImportRows(current => current.map(row => row.sourceRow === sourceRow
        ? { ...row, photoBrandReview: { ...row.photoBrandReview, replacement: { status: detection.flagged ? 'flagged' : 'clear', matches: detection.matches } } }
        : row));
    } catch {
      setSupplierImportRows(current => current.map(row => row.sourceRow === sourceRow
        ? { ...row, photoBrandReview: { ...row.photoBrandReview, replacement: { status: 'failed', matches: [] } } }
        : row));
    } finally {
      if (worker) {
        await withSupplierPhotoTimeout(
          () => worker!.terminate(),
          SUPPLIER_PHOTO_TIMEOUT_MS.terminate,
          'terminate',
        ).catch(() => undefined);
      }
    }
  };

  const handleSupplierPhotoSelect = (row: SupplierListDraftRow, file: File | undefined) => {
    setSupplierImportPhotoFiles(current => {
      const next = { ...current };
      if (file) next[row.sourceRow] = file;
      else delete next[row.sourceRow];
      return next;
    });
    setSupplierImportPhotoFailedRows(current => current.filter(sourceRow => sourceRow !== row.sourceRow));
    if (file) {
      const supplier = suppliers.find(item => item.id === editingSupplierId);
      void scanReplacementPhoto(row.sourceRow, file, supplierImportPageUrl, supplier);
    } else {
      setSupplierImportRows(current => current.map(item => {
        if (item.sourceRow !== row.sourceRow || !item.photoBrandReview) return item;
        const review = { ...item.photoBrandReview };
        delete review.replacement;
        return { ...item, photoBrandReview: review };
      }));
    }
  };

  const sanitizeExistingSupplierNames = async () => {
    if (!canWrite || !editingSupplierId || supplierNameCleanupBusy) return;
    setSupplierNameCleanupBusy(true);
    setSupplierNameCleanupNotice(null);
    try {
      const { data, error: cleanupError } = await supabase.rpc('sanitize_reseller_supplier_product_names', {
        p_supplier_id: editingSupplierId,
      });
      if (cleanupError) throw cleanupError;
      const updatedCount = Number(data) || 0;
      invalidateDbCache('products');
      const refreshedProducts = await db.list<Product>('products', ownerUid);
      const supplierProductIds = new Set(supplierDraftProductIds);
      onProductsImported(refreshedProducts.filter(product => supplierProductIds.has(product.id)));
      setSupplierNameCleanupNotice(updatedCount > 0
        ? `Actualizamos ${updatedCount} ${updatedCount === 1 ? 'nombre' : 'nombres'}. Los códigos internos se conservaron.`
        : 'No había nombres con códigos de proveedor para limpiar.');
    } catch {
      setSupplierNameCleanupNotice('No pudimos limpiar los nombres. Revisá tu conexión y volvé a intentar.');
    } finally {
      setSupplierNameCleanupBusy(false);
    }
  };

  const scanExistingSupplierPhotos = async () => {
    if (!canWrite || !editingSupplierId || supplierPhotoOcrProgress) return;
    const selectedProducts = products.filter(product => selectedSupplierProductSet.has(product.id));
    const targets = selectedProducts.flatMap(product => getProductPhotoUrls(product).map((url, index) => ({ product, url, index })));
    if (targets.length === 0) {
      setSupplierPhotoOcrNotice('La lista no tiene fotos para analizar.');
      return;
    }
    const supplier = suppliers.find(item => item.id === editingSupplierId);
    const run = ++supplierPhotoOcrRun.current;
    supplierPhotoOcrRows.current = [];
    const findings = new Map<string, Array<{ index: number; matches: string[] }>>();
    let worker: Awaited<ReturnType<typeof createSupplierPhotoOcrWorker>> | undefined;
    let processed = 0;
    setSupplierPhotoOcrProgress({ done: 0, total: targets.length });
    setSupplierPhotoOcrFailures(0);
    setSupplierPhotoOcrNotice(null);
    try {
      worker = await withSupplierPhotoTimeout(
        createSupplierPhotoOcrWorker,
        SUPPLIER_PHOTO_TIMEOUT_MS.worker,
        'worker',
      );
      const failures = await processSupplierPhotoBatch(targets, async target => {
        if (supplierPhotoOcrRun.current !== run) return;
        const thumbnailUrl = getProductThumbnailUrl(target.url);
        const storagePath = getSupplierAssetStoragePath(thumbnailUrl, supabaseProjectUrl);
        if (!storagePath) throw new Error('Foto fuera del almacenamiento del negocio.');
        const { data, error: downloadError } = await withSupplierPhotoTimeout(
          () => supabase.storage.from('assets').download(storagePath),
          SUPPLIER_PHOTO_TIMEOUT_MS.catalogDownload,
          'catalogDownload',
        );
        if (downloadError || !data) throw new Error('No se pudo leer la miniatura.');
        const detection = await withSupplierPhotoTimeout(
          () => inspectSupplierPhotoBrand(data, supplierPhotoIndicators(supplier, supplier?.catalogUrl ?? ''), worker!),
          SUPPLIER_PHOTO_TIMEOUT_MS.recognition,
          'recognition',
        );
        if (detection.flagged) {
          findings.set(target.product.id, [...(findings.get(target.product.id) ?? []), { index: target.index, matches: detection.matches }]);
        }
        processed++;
        if (processed % 5 === 0) await yieldToBrowser();
      }, (done, total) => {
        if (supplierPhotoOcrRun.current === run) setSupplierPhotoOcrProgress({ done, total });
      });
      if (supplierPhotoOcrRun.current !== run) return;
      const checkedAt = new Date().toISOString();
      for (const product of selectedProducts) {
        const matches = findings.get(product.id) ?? [];
        const wasFlagged = product.customFields?.supplierPhotoBrandFlag === true;
        if (matches.length === 0 && !wasFlagged) continue;
        const evidence = matches.map(item => `Foto ${item.index + 1}: ${item.matches.join(', ')}`).join('; ').slice(0, 1000);
        const saved = await db.update<Product>('products', product.id, {
          customFields: {
            ...(product.customFields ?? {}),
            supplierPhotoBrandFlag: matches.length > 0,
            supplierPhotoBrandApproved: matches.length > 0 && product.customFields?.supplierPhotoBrandApproved === true,
            supplierPhotoBrandFlaggedCount: matches.length,
            supplierPhotoBrandEvidence: evidence || null,
            supplierPhotoBrandCheckedAt: checkedAt,
          },
        });
        onProductsImported([saved]);
      }
      setSupplierPhotoOcrFailures(failures);
      const flaggedPhotos = Array.from(findings.values()).reduce((count, value) => count + value.length, 0);
      setSupplierPhotoOcrNotice(`Analizamos ${targets.length} fotos de la lista; ${flaggedPhotos} quedaron marcadas con texto asociado al proveedor.`);
    } catch {
      if (supplierPhotoOcrRun.current === run) setSupplierPhotoOcrNotice('No pudimos terminar el análisis de fotos importadas. Podés volver a intentarlo.');
    } finally {
      if (worker) {
        await withSupplierPhotoTimeout(
          () => worker!.terminate(),
          SUPPLIER_PHOTO_TIMEOUT_MS.terminate,
          'terminate',
        ).catch(() => undefined);
      }
      if (supplierPhotoOcrRun.current === run) setSupplierPhotoOcrProgress(null);
    }
  };

  const cancelSupplierPhotoAnalysis = () => {
    if (!supplierPhotoOcrProgress) return;
    supplierPhotoOcrRun.current += 1;
    const pendingRows = new Set(supplierPhotoOcrRows.current);
    supplierPhotoOcrRows.current = [];
    setSupplierImportRows(current => current.map(row => pendingRows.has(row.sourceRow)
      ? { ...row, photoBrandReview: { ...row.photoBrandReview, source: { status: 'unreviewed', matches: [] } } }
      : row));
    setSupplierPhotoOcrProgress(null);
    setSupplierPhotoOcrFailures(0);
    setSupplierPhotoOcrNotice('Análisis cancelado. Las fotos quedaron como "Foto sin revisar".');
  };

  const [supplierExtensionHelpOpen, setSupplierExtensionHelpOpen] = useState(false);
  const [supplierExtensionHelpVisible, setSupplierExtensionHelpVisible] = useState(false);

  const resellerDialogOpen = accessCodeDialogOpen || supplierExtensionHelpOpen || supplierImportConfirmation !== null
    || bulkConfirmation !== null || marginApplyConfirmation !== null || removalSupplier !== null || pdfPreview !== null || pdfExportOpen;
  const hideResellerBottomNavigation = displayMode === 'page'
    && (Boolean(editingPriceProduct) || selectedPriceProducts.length > 0 || resellerDialogOpen);
  useMobileAppChrome({ hideHeader: false, hideBottomNav: hideResellerBottomNavigation });

  useEffect(() => {
    if (displayMode !== 'page' || !editingPriceProduct) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scrollContainer = document.querySelector<HTMLElement>('.app-content');
    const previousOverflow = scrollContainer?.style.overflowY;
    const previousScrollTop = scrollContainer?.scrollTop ?? 0;
    if (scrollContainer) scrollContainer.style.overflowY = 'hidden';
    const focusFrame = window.requestAnimationFrame(() => editingPriceSheetRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEditingPriceProductId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener('keydown', onKeyDown);
      if (scrollContainer) {
        scrollContainer.style.overflowY = previousOverflow ?? '';
        scrollContainer.scrollTop = previousScrollTop;
      }
      if (previousFocus?.isConnected) window.requestAnimationFrame(() => previousFocus.focus());
    };
  }, [displayMode, editingPriceProduct?.id]);

  const handleSupplierImportPage = async () => {
    if (!supplierImportPageUrl.trim() || supplierImportReading || supplierPhotoOcrProgress) return;
    setSupplierImportReading(true);
    setError(null);
    setSupplierExtensionHelpVisible(false);
    setSupplierRivaCatalogSource(null);
    try {
      setSupplierImportScreenshot(null);
      setSupplierImportPhotoFiles({});
      const catalog = await extractSupplierListCatalog(supplierImportPageUrl);
      const isRivaCatalog = catalog.source === 'rivastock';
      const rivaSource = isRivaCatalog ? {
        slug: catalog.sourceSlug ?? '',
        businessName: catalog.originName ?? 'RivaStock',
      } : null;
      setSupplierRivaCatalogSource(rivaSource);
      setSupplierRivaCatalogShowInCatalog(true);
      const selectedSupplier = suppliers.find(supplier => supplier.id === editingSupplierId);
      const rememberedRate = Number(selectedSupplier?.catalogExchangeRate ?? 0);
      if (catalog.currency?.toUpperCase() === 'USD') {
        if (catalog.detectedRate && catalog.rateSource === 'product_pages') {
          setSupplierImportUsdRate(catalog.detectedRate);
          setSupplierImportRateNotice(`Cotización de ${selectedSupplier?.name ?? 'el proveedor'} detectada: ${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(catalog.detectedRate)} (leída de ${catalog.sampleCodes?.length ?? 3} productos).`);
          try { localStorage.setItem('rivastock:supplier-import-usd-rate', String(catalog.detectedRate)); } catch { /* Browser storage is optional. */ }
          if (selectedSupplier && editingSupplierId) {
            await saveSupplierCatalogExchangeRate(editingSupplierId, ownerUid, catalog.detectedRate);
            setSuppliers(current => current.map(supplier => supplier.id === editingSupplierId
              ? { ...supplier, catalogExchangeRate: catalog.detectedRate }
              : supplier));
          }
        } else if (rememberedRate > 0) {
          setSupplierImportUsdRate(rememberedRate);
          setSupplierImportRateNotice(`No pudimos detectar la cotización actual. Se usa la última guardada para ${selectedSupplier?.name ?? 'este proveedor'}: ${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(rememberedRate)}.`);
        } else {
          setSupplierImportUsdRate(0);
          setSupplierImportRateNotice('No pudimos detectar la cotización. Ingresala para calcular los costos en pesos.');
        }
      } else if (catalog.currency?.toUpperCase() === 'ARS' && catalog.rateSource === 'store_api') {
        setSupplierImportRateNotice('El proveedor devolvió precios en pesos argentinos; no hace falta convertirlos.');
      } else {
        setSupplierImportRateNotice(null);
      }
      const rows = (catalog.items.length > 0
        ? catalog.items.map((item, index) => ({
          sourceRow: index + 1,
          sourceCode: item.code,
          brand: item.brand ?? null,
          sourceCurrency: catalog.currency,
          name: item.name,
          supplierCost: item.price,
          category: item.category,
          imageUrl: item.imageUrl,
          ...(item.imageUrls?.length ? { imageUrls: item.imageUrls } : {}),
          ...(isRivaCatalog ? { marginMode: 'percent' as const, marginValue: 0 } : {}),
          error: !item.name ? 'Falta el nombre del producto.'
            : item.price === null || item.price <= 0 ? 'Sin precio, revisar.'
              : null,
        }))
        : parseSupplierListText(catalog.text ?? '')).map(normalizeSupplierImportRow);
      if (rows.length === 0) throw new Error('No encontramos texto para revisar en esa página.');
      setSupplierImportRows(rows);
      setSupplierImportCurrency(catalog.currency);
      setSupplierImportFileName(supplierImportPageUrl.trim());
      setSupplierImportOnlyPhotos(true);
      setSupplierImportPhotoFailures(0);
      setSupplierImportPhotoFailedRows([]);
      setSupplierImportProductIdsByRow({});
      void scanSupplierImportPhotos(rows, supplierImportPageUrl.trim(), selectedSupplier, undefined, isRivaCatalog);
      if (displayMode === 'page') setSupplierImportStep(2);
    } catch (importError) {
      const message = importError instanceof Error ? importError.message : 'No pudimos leer esa página.';
      const needsExtensionHelp = supplierImportSourceType === 'link' && /no encontramos productos|no encontramos texto|tienda carga|proveedor carga productos con javascript/i.test(message);
      setSupplierExtensionHelpVisible(needsExtensionHelp);
      setError(needsExtensionHelp
        ? message.startsWith('Este proveedor carga productos con JavaScript') ? message
          : 'Esta tienda carga los productos con JavaScript. Abrila en Chrome en tu PC y tocá el ícono de RivaStock → Importar productos de esta página.'
        : message);
    } finally {
      setSupplierImportReading(false);
    }
  };

  const handleReadSupplierImportWithAI = async () => {
    if (supplierImportRows.length === 0 || supplierImportReading || supplierImportIncludesTax === null) return;
    const uncertainRows = supplierImportRows.filter(row => row.error !== null);
    if (uncertainRows.length === 0) {
      setSupplierImportAiStatus('No hay filas dudosas para revisar con IA.');
      return;
    }
    setSupplierImportReading(true);
    setSupplierImportAiStatus(null);
    try {
      const batches = buildSupplierListAiBatches(uncertainRows, supplierImportIncludesTax);
      const revisedRows = new Map<number, SupplierListDraftRow>();
      for (let index = 0; index < batches.length; index++) {
        setSupplierImportAiStatus(`Revisando con IA: tanda ${index + 1} de ${batches.length}…`);
        const job = await createAIJob(
          buildSupplierListAiPrompt(batches[index], supplierImportIncludesTax),
          'codex',
          crypto.randomUUID(),
          { includeBusinessContext: false, includeProjectContext: false, modelId: 'gpt-6-luna', reasoningEffort: 'low' },
        );
        const deadline = Date.now() + 120_000;
        let current = job;
        while ((current.status === 'pending' || current.status === 'processing') && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 1_500));
          current = await getAIJob(job.id);
        }
        if (current.status !== 'completed' || !current.output) {
          throw new Error(current.error || 'La central de IA no respondió a tiempo.');
        }
        for (const row of parseSupplierListAiOutput(current.output, batches[index])) revisedRows.set(row.sourceRow, row);
      }
      setSupplierImportRows(rows => rows.map(row => revisedRows.get(row.sourceRow) ?? row));
      setSupplierImportAiStatus(`La IA revisó ${revisedRows.size} filas dudosas.`);
    } catch (readError) {
      setSupplierImportAiStatus(`La central de IA no está disponible. La lista ya leída se conserva; podés revisar y corregir las filas manualmente. ${readError instanceof Error ? readError.message : ''}`.trim());
    } finally {
      setSupplierImportReading(false);
    }
  };

  const getSupplierImportMarginOverride = (row: SupplierListDraftRow) => (
    Number.isFinite(row.marginValue)
      ? { mode: row.marginMode ?? 'percent' as const, value: Number(row.marginValue), minimumProfit: null, maximumProfit: null }
      : Number.isFinite(row.marginPercent)
        ? { mode: 'percent' as const, value: Number(row.marginPercent), minimumProfit: null, maximumProfit: null }
        : null
  );
  const getSupplierImportEffectiveMarginPercent = (entry: SupplierImportReviewEntry): number => (
    entry.supplierCostLocal && entry.suggestedProfit !== null
      ? Math.max(0, entry.suggestedProfit / entry.supplierCostLocal * 100)
      : 0
  );

  const selectedSupplierProductSet = useMemo(() => new Set(supplierDraftProductIds), [supplierDraftProductIds]);
  const supplierMatchingProducts = useMemo(() => editingSupplierId
    ? getSupplierImportMatchingProducts(products, supplierDraftProductIds, editingSupplierId)
    : products.filter(product => selectedSupplierProductSet.has(product.id)),
  [editingSupplierId, products, selectedSupplierProductSet, supplierDraftProductIds]);
  const supplierPhotoBrandFlaggedProducts = useMemo(() => products.filter(product => (
    selectedSupplierProductSet.has(product.id) && product.customFields?.supplierPhotoBrandFlag === true
  )), [products, selectedSupplierProductSet]);
  const supplierImportReview = useMemo(() => planSupplierImport({
    rows: supplierImportRows,
    supplierProducts: supplierMatchingProducts,
    currency: supplierImportCurrency,
    usdRate: supplierImportUsdRate,
    discountPercent: discount,
    rounding: marginRules.rounding,
    marginRules,
    marginRuleForRow: row => getSupplierImportMarginOverride(row),
    categoryForRow: row => categories.find(category => category.id === row.targetCategoryId)?.name ?? row.category,
    hasReplacementForRow: row => Boolean(supplierImportPhotoFiles[row.sourceRow]),
    preserveZeroMarginPrice: Boolean(supplierRivaCatalogSource),
  }), [categories, discount, marginRules, supplierMatchingProducts, supplierImportCurrency, supplierImportRows, supplierImportUsdRate, supplierImportPhotoFiles, supplierRivaCatalogSource]);
  const supplierImportCounts = useMemo(() => supplierImportReview.reduce((counts, entry) => {
    counts[entry.action]++;
    return counts;
  }, { new: 0, updated: 0, unchanged: 0, review: 0, no_price: 0 }), [supplierImportReview]);
  const supplierImportExample = supplierImportReview.find(entry => entry.supplierCostLocal !== null && entry.suggestedSalePrice !== null);
  const supplierImportFiltered = useMemo(() => {
    const query = supplierImportSearch.trim().toLocaleLowerCase('es-AR');
    return supplierImportReview.filter(entry => (
      (!supplierImportCategoryFilter || entry.row.category === supplierImportCategoryFilter)
      && (!query || `${entry.row.name} ${entry.row.sourceCode ?? ''} ${entry.row.brand ?? ''} ${entry.row.category}`.toLocaleLowerCase('es-AR').includes(query))
      && (!supplierImportOnlyPhotos || Boolean(
        supplierImportPhotoFiles[entry.row.sourceRow]
        || getSupplierImportImageUrls(entry.row, supplierImportPageUrl, Boolean(supplierRivaCatalogSource)).length > 0
        || hasProductPhoto(entry.existingProduct),
      ))
    ));
  }, [supplierImportCategoryFilter, supplierImportOnlyPhotos, supplierImportPageUrl, supplierImportPhotoFiles, supplierImportReview, supplierImportSearch, supplierRivaCatalogSource]);
  const supplierImportPageCount = Math.max(1, Math.ceil(supplierImportFiltered.length / 50));
  const supplierImportPageRows = supplierImportFiltered.slice(supplierImportPage * 50, supplierImportPage * 50 + 50);
  const supplierImportFilteredReadyCount = supplierImportFiltered.filter(entry => ['new', 'updated', 'unchanged'].includes(entry.action)).length;
  const supplierImportFilteredUncategorizedCount = supplierImportFiltered.filter(entry => {
    if (!['new', 'updated', 'unchanged'].includes(entry.action)) return false;
    const selectedCategory = categories.some(category => category.id === entry.row.targetCategoryId);
    const sourceCategoryMatch = categories.some(category => normalizeSupplierCategoryKey(category.name) === normalizeSupplierCategoryKey(entry.row.category));
    return !selectedCategory && !sourceCategoryMatch;
  }).length;
  const supplierImportFilteredExistingNoPriceCount = supplierImportFiltered.filter(entry => entry.action === 'no_price' && entry.existingProduct).length;
  const supplierImportWithPhotoCount = supplierImportReview.filter(entry => Boolean(
    supplierImportPhotoFiles[entry.row.sourceRow]
    || (getSupplierImportImageUrls(entry.row, supplierImportPageUrl, Boolean(supplierRivaCatalogSource)).length > 0 && !supplierImportPhotoFailedRows.includes(entry.row.sourceRow))
    || hasProductPhoto(entry.existingProduct),
  )).length;
  const supplierImportWithoutPhotoCount = supplierImportReview.length - supplierImportWithPhotoCount;
  const supplierImportFilterLabel = [supplierImportSearch.trim(), supplierImportCategoryFilter].filter(Boolean).join(' · ');

  const handleAddSupplierImportBatch = async (confirmed = false) => {
    if (!list || !editingSupplierId || !canWrite || supplierSaving || supplierImportIncludesTax === null) return;
    const ready = supplierImportFiltered.filter(entry => entry.action === 'new' || entry.action === 'updated' || entry.action === 'unchanged');
    const noPriceEntries = supplierImportFiltered.filter(entry => entry.action === 'no_price' && entry.existingProduct);
    if (ready.length === 0 && noPriceEntries.length === 0) return;
    const filterText = supplierImportFilterLabel ? ` de "${supplierImportFilterLabel}"` : '';
    const photoTargets: Array<{ entry: typeof ready[number]; file?: File; sourceUrl?: string }> = ready.flatMap(entry => {
      const file = supplierImportPhotoFiles[entry.row.sourceRow];
      if (file) return [{ entry, file, sourceUrl: undefined as string | undefined }];
      const sourceUrls = getSupplierImportImageUrls(entry.row, supplierImportPageUrl, Boolean(supplierRivaCatalogSource));
      return sourceUrls.length > 0 && shouldReplaceWithSupplierPhoto(entry.existingProduct, supplierImportPageUrl)
        ? sourceUrls.map(sourceUrl => ({ entry, sourceUrl }))
        : [];
    });
    if (!confirmed) {
      setSupplierImportConfirmation({ count: ready.length, noPriceCount: noPriceEntries.length, withPhoto: supplierImportOnlyPhotos, filterText });
      return;
    }
    setSupplierImportConfirmation(null);
    setSupplierSaving(true);
    setError(null);
    setSupplierImportBatchProgress(ready.length > 0 ? { done: 0, total: ready.length } : null);
    setSupplierImportPhotoProgress(photoTargets.length ? { done: 0, total: photoTargets.length } : null);
    setSupplierImportPhotoFailures(0);
    setSupplierImportPhotoFailedRows([]);
    try {
      if (photoTargets.length) {
        // Each original is capped at 60 KB and each thumbnail at 30 KB.
        // Reserve the upper bound before any product or category is written.
        await assertStorageUploadAllowed('assets', photoTargets.length * 90_000);
      }
      const resolvedIds = new Map<number, string>();
      for (const entry of ready) {
        const id = entry.existingProduct?.id ?? supplierImportProductIdsByRow[entry.row.sourceRow] ?? crypto.randomUUID();
        resolvedIds.set(entry.row.sourceRow, id);
      }
      setSupplierImportProductIdsByRow(current => ({
        ...current,
        ...Object.fromEntries(resolvedIds.entries()),
      }));

      const updatedProducts: Product[] = [];
      const productsById = new Map<string, Product>();
      const noPriceUpdatedProducts: Product[] = [];
      for (const entry of noPriceEntries) {
        const product = entry.existingProduct!;
        if (product.customFields?.[SUPPLIER_IMPORT_PRICE_STATUS_FIELD] === 'Sin precio'
          && product.customFields?.supplierImportSupplierId === editingSupplierId) continue;
        const saved = await db.update<Product>('products', product.id, markSupplierProductWithoutPrice(product, editingSupplierId));
        noPriceUpdatedProducts.push(saved);
      }
      for (let start = 0; start < ready.length; start += 50) {
        const batch = ready.slice(start, start + 50);
        const createRows: Product[] = [];
        const updateRows: Product[] = [];
        for (const entry of batch) {
          if (entry.action === 'unchanged') continue;
          const existing = entry.existingProduct;
          const sourceCategory = entry.row.category.trim();
          const sourceName = entry.row.name.trim();
          const previousSourceName = String(existing?.customFields?.supplierImportSourceName ?? '').trim();
          const preserveCustomName = Boolean(existing && (
            existing.customFields?.supplierImportCustomName === true
            || !previousSourceName
            || existing.name.trim().toLocaleLowerCase('es-AR') !== previousSourceName.toLocaleLowerCase('es-AR')
          ));
          const previousImportCategoryId = String(existing?.customFields?.supplierImportCategoryId ?? '').trim();
          const preserveCustomCategory = Boolean(existing && (
            existing.customFields?.supplierImportCustomCategory === true
            || (previousImportCategoryId && existing.categoryId !== previousImportCategoryId)
          ));
          const resolvedCategory = preserveCustomCategory
            ? { categoryId: existing!.categoryId, category: existing!.category }
            : resolveSupplierImportCategory(sourceCategory, entry.row.targetCategoryId, categories);
          const now = new Date().toISOString();
          const photoBrandFields = supplierPhotoReviewFields(entry.row.photoBrandReview, Boolean(supplierImportPhotoFiles[entry.row.sourceRow]));
          const customFields = { ...(existing?.customFields ?? {}), ...(photoBrandFields ?? {}) };
          Object.assign(customFields, clearSupplierProductNoPriceStatus(customFields, editingSupplierId));
          customFields.supplierImportSupplierId = editingSupplierId;
          customFields.supplierImportSourceName = sourceName;
          customFields.supplierImportCategoryId = resolvedCategory.categoryId;
          customFields.supplierImportSourceCategory = sourceCategory;
          if (preserveCustomName) customFields.supplierImportCustomName = true;
          if (preserveCustomCategory) customFields.supplierImportCustomCategory = true;
          if (supplierRivaCatalogSource) customFields.rivaCatalogSupplierImport = true;
          else delete customFields.rivaCatalogSupplierImport;
          if (entry.row.brand) customFields.supplierBrand = entry.row.brand.slice(0, 100);
          else delete customFields.supplierBrand;
          const product: Product = {
            ...(existing ?? {} as Product),
            id: resolvedIds.get(entry.row.sourceRow)!,
            name: preserveCustomName ? existing!.name : sourceName,
            categoryId: resolvedCategory.categoryId,
            category: resolvedCategory.category,
            purchasePrice: existing?.purchasePrice ?? 0,
            salePrice: entry.suggestedSalePrice ?? 0,
            stock: existing?.stock ?? 0,
            minStock: existing?.minStock ?? 0,
            imageUrl: existing?.imageUrl,
            images: existing?.images ?? [],
            showInCatalog: supplierRivaCatalogSource
              ? supplierRivaCatalogShowInCatalog
              : existing?.showInCatalog ?? false,
            catalogOnly: true,
            catalogCost: entry.supplierCostLocal,
            barcode: normalizeBarcode(entry.row.sourceCode ?? existing?.barcode ?? '') || undefined,
            ...(Object.keys(customFields).length ? { customFields } : {}),
            ownerUid,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          };
          if (existing) updateRows.push(product); else createRows.push(product);
        }
        if (createRows.length) {
          const { data, error: insertError } = await supabase.from('products')
            .insert(createRows.map(product => toDb(product as unknown as Record<string, unknown>)))
            .select('*');
          if (insertError) throw new Error(`No se pudo guardar una tanda de productos: ${insertError.message}`);
          const inserted = (data ?? []).map(row => fromDb<Product>(row as Record<string, unknown>));
          updatedProducts.push(...inserted);
          inserted.forEach(product => productsById.set(product.id, product));
        }
        for (let index = 0; index < updateRows.length; index += 10) {
          const saved = await Promise.all(updateRows.slice(index, index + 10).map(product => db.update<Product>('products', product.id, product)));
          updatedProducts.push(...saved);
          saved.forEach(product => productsById.set(product.id, product));
        }
        setSupplierImportBatchProgress({ done: Math.min(start + batch.length, ready.length), total: ready.length });
      }

      for (const entry of ready) {
        const id = resolvedIds.get(entry.row.sourceRow)!;
        if (!productsById.has(id) && entry.existingProduct) productsById.set(id, entry.existingProduct);
      }
      if (updatedProducts.length || noPriceUpdatedProducts.length) {
        onProductsImported([...updatedProducts, ...noPriceUpdatedProducts]);
        setSupplierDraftProductIds(current => Array.from(new Set([...current, ...updatedProducts.map(product => product.id)])));
      }

      const photoUpdatedProducts: Product[] = [];
      const failedPhotoRows: number[] = [];
      const copiedRivaPhotos = new Map<number, string[]>();
      const photoFailures = await processSupplierPhotoBatch(photoTargets, async target => {
        const id = resolvedIds.get(target.entry.row.sourceRow)!;
        const currentProduct = productsById.get(id);
        if (!currentProduct) throw new Error('No se encontró el producto importado.');
        const sourceUrl = target.sourceUrl;
        let file = target.file ?? null;
        if (!file && sourceUrl) {
          if (supplierRivaCatalogSource) {
            file = await withSupplierPhotoTimeout(
              () => fetchRivaCatalogImage(sourceUrl),
              SUPPLIER_PHOTO_TIMEOUT_MS.catalogDownload,
              'catalogDownload',
            );
          } else {
            if (supplierExtensionCaptureId) {
              file = await withSupplierPhotoTimeout(
                () => fetchSupplierCapturePhotoWithFallback(supplierExtensionCaptureId, sourceUrl, supplierImportPageUrl, SUPPLIER_PHOTO_TIMEOUT_MS.extensionResponse),
                SUPPLIER_CAPTURE_PHOTO_TIMEOUT_MS,
                'catalogDownload',
              );
            } else {
              file = await withSupplierPhotoTimeout(
                () => fetchSupplierCatalogImage(sourceUrl, supplierImportPageUrl),
                SUPPLIER_PHOTO_TIMEOUT_MS.catalogDownload,
                'catalogDownload',
              );
            }
          }
        }
        if (!file) throw new Error('No se encontró una foto válida.');
        const prepared = await prepareSupplierCatalogPhoto(file);
        const photoUrl = await uploadPreparedSupplierCatalogPhoto(prepared, ownerUid, id, sourceUrl);
        if (supplierRivaCatalogSource && sourceUrl) {
          copiedRivaPhotos.set(target.entry.row.sourceRow, [
            ...(copiedRivaPhotos.get(target.entry.row.sourceRow) ?? []),
            photoUrl,
          ]);
          return;
        }
        const updated = target.file
          ? withImportedProductPhoto(currentProduct, photoUrl, undefined, true)
          : withImportedProductPhoto(currentProduct, photoUrl, supplierImportPageUrl);
        const saved = await db.update<Product>('products', id, updated);
        productsById.set(id, saved);
        photoUpdatedProducts.push(saved);
      }, (done, total) => setSupplierImportPhotoProgress({ done, total }), target => {
        if (!failedPhotoRows.includes(target.entry.row.sourceRow)) failedPhotoRows.push(target.entry.row.sourceRow);
      });
      if (supplierRivaCatalogSource) {
        for (const [sourceRow, photoUrls] of copiedRivaPhotos) {
          const entry = ready.find(item => item.row.sourceRow === sourceRow);
          if (!entry) continue;
          const id = resolvedIds.get(sourceRow)!;
          const currentProduct = productsById.get(id);
          if (!currentProduct) continue;
          const saved = await db.update<Product>('products', id, withImportedProductPhotos(currentProduct, photoUrls, supplierImportPageUrl));
          productsById.set(id, saved);
          photoUpdatedProducts.push(saved);
        }
      }
      if (photoUpdatedProducts.length) onProductsImported(photoUpdatedProducts);
      setSupplierImportPhotoFailures(photoFailures);
      setSupplierImportPhotoFailedRows(failedPhotoRows);

      const allProductIds = getSupplierProductIdsAfterImport(supplierDraftProductIds, supplierImportFiltered, resolvedIds);
      const savedSupplierList = await saveResellerSupplierList({ priceListId: list.id, supplierId: editingSupplierId, productIds: allProductIds });
      setSupplierDraftProductIds(savedSupplierList.productIds);
      const prices = ready.flatMap(entry => {
        const productId = resolvedIds.get(entry.row.sourceRow);
        return productId && entry.supplierCostLocal !== null ? [{
          productId,
          supplierCost: entry.supplierCostLocal,
          marginPercent: getSupplierImportEffectiveMarginPercent(entry),
          roundingStep: marginRules.rounding === 'none' ? 0 as const : marginRules.rounding,
        }] : [];
      });
      if (prices.length) await saveResellerSupplierListPricingBatch(savedSupplierList.id, prices);
      const mappingCandidates = new Map<string, { sourceCategory: string; targetCategoryIds: Set<string> }>();
      for (const entry of ready) {
        const sourceCategory = entry.row.category.trim();
        const resolvedCategory = resolveSupplierImportCategory(sourceCategory, entry.row.targetCategoryId, categories);
        if (!sourceCategory || !resolvedCategory.categoryId) continue;
        const key = normalizeSupplierCategoryKey(sourceCategory);
        const candidate = mappingCandidates.get(key) ?? { sourceCategory, targetCategoryIds: new Set<string>() };
        candidate.targetCategoryIds.add(resolvedCategory.categoryId);
        mappingCandidates.set(key, candidate);
      }
      const remembered = [...mappingCandidates.entries()].flatMap(([sourceCategoryKey, candidate]) => candidate.targetCategoryIds.size === 1 ? [{
        supplierId: editingSupplierId,
        sourceCategoryKey,
        sourceCategoryLabel: candidate.sourceCategory,
        targetCategoryId: [...candidate.targetCategoryIds][0],
      }] : []);
      if (remembered.length) {
        try {
          await saveSupplierCategoryMappings(ownerUid, remembered);
          setSupplierCategoryMappings(current => {
            const next = new Map(current);
            for (const mapping of remembered) next.set(`${mapping.supplierId}:${mapping.sourceCategoryKey}`, mapping.targetCategoryId!);
            return next;
          });
        } catch {
          setSupplierImportAiStatus('Los productos se guardaron, pero no pudimos recordar las categorías para este proveedor.');
        }
      }
      await reloadSupplierLists();
      if (supplierExtensionCaptureId) {
        await acknowledgeSupplierCapture(supplierExtensionCaptureId).catch(() => {});
        setSupplierExtensionCaptureId(null);
      }
      setSupplierImportBatchProgress(ready.length > 0 ? { done: ready.length, total: ready.length } : null);
      showToast(`Importación lista: ${supplierImportCounts.new} nuevos, ${supplierImportCounts.updated} actualizados, ${supplierImportCounts.unchanged} sin cambios y ${supplierImportCounts.no_price} sin precio, no se importan.`, 'success');
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : 'No pudimos completar la importación. Podés reintentar; los productos ya guardados se conservan.');
    } finally {
      setSupplierSaving(false);
    }
  };

  const persistSupplierImportRate = async (rate: number) => {
    if (!editingSupplierId || !Number.isFinite(rate) || rate <= 0) return;
    try {
      await saveSupplierCatalogExchangeRate(editingSupplierId, ownerUid, rate);
      setSuppliers(current => current.map(supplier => supplier.id === editingSupplierId
        ? { ...supplier, catalogExchangeRate: rate }
        : supplier));
      setSupplierImportRateNotice(`Cotización guardada para ${suppliers.find(supplier => supplier.id === editingSupplierId)?.name ?? 'el proveedor'}.`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'No pudimos guardar la cotización.');
    }
  };

  const updateSupplierImportRow = (sourceRow: number, patch: Partial<SupplierListDraftRow>) => {
    setSupplierImportRows(current => current.map(row => {
      if (row.sourceRow !== sourceRow) return row;
      const next = { ...row, ...patch };
      const error = !next.name.trim() ? 'Falta el nombre del producto.'
        : next.supplierCost === null || next.supplierCost <= 0 ? 'Revisá el precio de costo.' : null;
      return { ...next, error };
    }));
  };

  const openSupplierCategoryOrganization = () => {
    setSupplierCategorySelections(Object.fromEntries(supplierCategoryReviewGroups.map(group => [group.key, group.suggestedCategoryId ?? ''])));
    setSupplierCategoryOrganizationError(null);
    setSupplierCategoryOrganizationOpen(true);
  };

  const handleApplySupplierCategoryOrganization = async () => {
    if (!canWrite || supplierCategoryOrganizationBusy) return;
    const selections = supplierCategoryReviewGroups.map(group => ({
      group,
      category: categories.find(category => category.id === supplierCategorySelections[group.key]),
    }));
    if (selections.some(selection => !selection.category)) {
      setSupplierCategoryOrganizationError('Elegí una categoría de tu tienda para cada grupo antes de aplicar.');
      return;
    }
    setSupplierCategoryOrganizationBusy(true);
    setSupplierCategoryOrganizationError(null);
    try {
      const updatedProducts: Product[] = [];
      for (const { group, category } of selections) {
        if (!category) continue;
        const matchingProducts = products.filter(product => group.productIds.includes(product.id));
        for (let start = 0; start < matchingProducts.length; start += 10) {
          const saved = await Promise.all(matchingProducts.slice(start, start + 10).map(async product => {
            const sourceCategory = String(product.customFields?.supplierImportSourceCategory ?? product.category ?? group.sourceCategory).trim();
            const customFields = {
              ...(product.customFields ?? {}),
              supplierImportSupplierId: group.supplierId,
              supplierImportSourceCategory: sourceCategory,
            };
            const { data, error: updateError } = await supabase.from('products')
              .update(toDb({ categoryId: category.id, category: category.name, customFields }))
              .eq('user_id', ownerUid)
              .eq('id', product.id)
              .select('*')
              .single();
            if (updateError || !data) throw new Error(updateError?.message ?? `No se pudo ordenar ${product.name}.`);
            return fromDb<Product>(data as Record<string, unknown>);
          }));
          updatedProducts.push(...saved);
        }
      }
      const mappingRows = selections.flatMap(({ group, category }) => category ? [{
        supplierId: group.supplierId,
        sourceCategoryKey: normalizeSupplierCategoryKey(group.sourceCategory),
        sourceCategoryLabel: group.sourceCategory,
        targetCategoryId: category.id,
      }] : []);
      await saveSupplierCategoryMappings(ownerUid, mappingRows);
      setSupplierCategoryMappings(current => {
        const next = new Map(current);
        for (const mapping of mappingRows) next.set(`${mapping.supplierId}:${mapping.sourceCategoryKey}`, mapping.targetCategoryId!);
        return next;
      });
      onProductsImported(updatedProducts);
      setSupplierCategoryOrganizationOpen(false);
      showToast(`Se ordenaron ${updatedProducts.length.toLocaleString('es-AR')} productos en tus categorías.`, 'success');
    } catch (applyError) {
      setSupplierCategoryOrganizationError(applyError instanceof Error ? applyError.message : 'No pudimos aplicar las categorías.');
    } finally {
      setSupplierCategoryOrganizationBusy(false);
    }
  };

  const handlePdf = async (
    action: 'preview' | 'download',
    scope: 'full' | 'filtered' | 'selected' = pdfExportScope,
    format: 'compact' | 'photos' = pdfExportFormat,
    groupByCategory = pdfExportGrouped,
  ) => {
    if (!list || generating || items.length === 0) return;
    const useNativePdfPreview = action === 'preview' && window.matchMedia(
      '(max-width: 767px), (hover: none) and (pointer: coarse)',
    ).matches;
    const previewWindow = useNativePdfPreview ? window.open('', '_blank') : null;
    setGenerating(true);
    try {
      const draftList = { ...list, defaultDiscountPercent: discount };
      const listedProducts = buildPriceListProducts(products, draftList, items);
      const exportProducts = scope === 'full'
        ? listedProducts
        : buildPriceListProducts(
          scope === 'filtered'
            ? resellerVisibleProducts.filter(product => itemByProductId.has(product.id))
            : selectedPriceProducts.filter(product => itemByProductId.has(product.id)),
          draftList,
          items,
        );
      const commercialNotice = getCommercialRuleMessage({
        minimumRule,
        minimumOrderAmount,
        minimumOrderQuantity,
      });
      const productUrlByProductId = publicCatalogUrl && publicEnabled
        ? exportProducts.reduce<Record<string, string>>((urls, product) => {
          const catalogUrl = new URL(publicCatalogUrl);
          const catalogBase = `${catalogUrl.origin}${catalogUrl.pathname.replace(/\/+$/, '')}/`;
          const productUrl = new URL(encodeURIComponent(product.id), catalogBase);
          productUrl.searchParams.set('channel', 'reseller');
          const supplierListId = itemByProductId.get(product.id)?.supplierListId ?? supplierListByProductId.get(product.id)?.id;
          const round = supplierRounds.find(candidate => candidate.supplierListId === supplierListId && candidate.status === 'open' && Date.parse(candidate.closesAt) > Date.now());
          if (round) productUrl.searchParams.set('round', round.id);
          urls[product.id] = productUrl.toString();
          return urls;
        }, {})
        : undefined;
      const pdf = await createPriceListPdf({
        products: exportProducts,
        categories,
        businessName,
        currencySymbol,
        inventoryOwners,
        title: format === 'photos' ? 'Catálogo para revendedores' : 'Lista de precios para revendedores',
        fileNamePrefix: format === 'photos' ? 'catalogo-revendedores' : 'lista-revendedores',
        availabilityByProductId: buildAvailabilityMap(items),
        commercialNotice,
        includeInventoryOwner: false,
        includeInternalNotes: false,
        includePhotos: format === 'photos',
        includeCode: false,
        productUrlByProductId,
        groupByCategory,
      });
      const url = URL.createObjectURL(pdf.blob);
      if (action === 'preview') {
        if (previewWindow && !previewWindow.closed) {
          previewWindow.location.replace(url);
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
          showToast('El PDF se abrió en el visor de tu dispositivo.', 'success');
        } else {
          setPdfPreview({ url, fileName: pdf.fileName });
          showToast('Vista previa del PDF generada.', 'success');
        }
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = pdf.fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch (pdfError) {
      previewWindow?.close();
      console.error('[ResellerPriceList] PDF error:', pdfError);
      showToast('No se pudo generar el PDF.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleShareCatalog = async () => {
    if (!publicCatalogUrl) {
      showToast('Todavía no hay un catálogo público configurado.', 'info');
      return;
    }
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Catálogo para revendedores', url: publicCatalogUrl });
      } else {
        await navigator.clipboard.writeText(publicCatalogUrl);
        showToast('Enlace del catálogo copiado.', 'success');
      }
    } catch (shareError) {
      if (shareError instanceof DOMException && shareError.name === 'AbortError') return;
      try {
        await navigator.clipboard.writeText(publicCatalogUrl);
        showToast('Enlace del catálogo copiado.', 'success');
      } catch {
        showToast('No pudimos compartir el catálogo desde este navegador.', 'error');
      }
    }
  };

  return (
    <>
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={displayMode === 'page' && pageTab === 'super-offers' ? 'Súper ofertas' : 'Lista de precios para revendedores'}
      inline={displayMode === 'page'}
      className={displayMode === 'page'
        ? 'reseller-module-page w-full min-w-0 text-[var(--ink)]'
        : 'h-[100dvh] max-h-[100dvh] w-full max-w-6xl rounded-none sm:h-[calc(100dvh_-_2rem)] sm:max-h-[calc(100dvh_-_2rem)] sm:w-[calc(100%_-_2rem)] sm:rounded-2xl'}
    >
      {displayMode === 'page' && pageTab !== 'super-offers' && <>
        <header className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)] sm:text-3xl">Revendedores</h1>
            <p className="mt-1 max-w-2xl text-sm text-[var(--ink-muted)]">Tu lista de precios, tus proveedores y los encargos de tus revendedores.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {publicCatalogUrl && <a href={publicCatalogUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm font-semibold text-[var(--ink)] hover:bg-[var(--surface-2)]">Ver como revendedor</a>}
            <button type="button" onClick={() => void handleShareCatalog()} className="inline-flex min-h-10 items-center justify-center rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-ink)]">Compartir catálogo</button>
          </div>
        </header>
        <nav role="tablist" aria-label="Secciones de Revendedores" className="mb-5 flex w-full min-w-0 max-w-full gap-2 overflow-x-auto border-b border-[var(--line)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {([
            ['summary', 'Resumen'],
            ['prices', 'Lista de precios'],
            ['providers', 'Proveedores'],
            ['orders', 'Encargos'],
            ['settings', 'Ajustes'],
          ] as const).map(([tab, label]) => <button key={tab} type="button" role="tab" aria-selected={pageTab === tab} onClick={() => setPageTab(tab)} className={cn('min-h-11 shrink-0 whitespace-nowrap rounded-t-lg border-b-2 px-3 text-sm font-semibold transition-colors', pageTab === tab ? 'border-[var(--accent)] text-[var(--accent-text)]' : 'border-transparent text-[var(--ink-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]')}>
            {label}
          </button>)}
        </nav>
      </>}
      {loading ? (
        <div className="flex min-h-64 items-center justify-center">
          <Loader2 className="animate-spin text-[#365fad]" size={32} />
        </div>
      ) : error ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          {error}
          {supplierExtensionHelpVisible && <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => setSupplierExtensionHelpOpen(true)} className="min-h-10 rounded-lg bg-rose-800 px-3 text-sm font-semibold text-white">Cómo hacerlo</button>
            <a href="/downloads/rivastock-facebook.zip" download="rivastock-facebook.zip" className="inline-flex min-h-10 items-center rounded-lg border border-rose-300 px-3 text-sm font-semibold text-rose-900 dark:border-rose-800 dark:text-rose-100">Instalar o actualizar la extensión</a>
          </div>}
        </div>
      ) : list ? (
        <div className={displayMode === 'page' ? 'space-y-5' : 'flex h-full min-h-0 flex-col gap-3 sm:gap-5'}>
          {displayMode === 'page' && supplierExtensionCapture && <section aria-label="Captura recibida desde la extensión" className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4">
            <div><h2 className="text-base font-semibold text-[var(--ink)]">Recibimos {supplierExtensionCapture.count} productos de {new URL(supplierExtensionCapture.origin).hostname}</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">La captura queda en esta pantalla. No se guardó ningún producto ni se enviaron cookies o datos de sesión.</p></div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
              <label className="text-xs font-semibold text-[var(--ink-muted)]">Proveedor<select aria-label="Proveedor para la captura" value={supplierExtensionSupplierId} onChange={event => setSupplierExtensionSupplierId(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]">
                <option value="">Elegí un proveedor</option>
                {suppliers.filter(supplier => supplier.isActive).map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </select></label>
              <button type="button" onClick={() => { const supplier = suppliers.find(item => item.id === supplierExtensionSupplierId); if (supplier) continueSupplierExtensionCapture(supplier); }} disabled={!canWrite || supplierExtensionBusy || !supplierExtensionSupplierId} className="min-h-11 self-end rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">Seguir a Precios</button>
              {!suppliers.some(supplier => supplier.catalogUrl === supplierExtensionCapture.origin) && <button type="button" onClick={() => void createSupplierFromCapture()} disabled={!canWrite || supplierExtensionBusy} className="min-h-11 self-end rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)] disabled:opacity-50">{supplierExtensionBusy ? 'Creando…' : `Crear ${new URL(supplierExtensionCapture.origin).hostname}`}</button>}
            </div>
            {supplierExtensionCapture.warnings.map(warning => <p key={warning} className="text-xs text-[var(--ink-muted)]">{warning}</p>)}
            {supplierExtensionStatus && <p role="status" className="text-sm text-[var(--ink-muted)]">{supplierExtensionStatus}</p>}
          </section>}
          {displayMode === 'page' && pageTab === 'summary' && <section role="tabpanel" aria-label="Resumen de Revendedores" className="space-y-5">
            <div className="flex flex-col gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold text-[var(--ink)]">Tu catálogo para revendedores</h2>
                  <span className="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-muted)]">{publicEnabled ? 'Publicado' : 'Sin publicar'}</span>
                </div>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">{getCommercialRuleMessage({ minimumRule, minimumOrderAmount, minimumOrderQuantity }) || 'Sin compra mínima'} · {discount}% de descuento</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setPageTab('prices')} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">Lista de precios</button>
                <button type="button" onClick={() => setPageTab('providers')} className="min-h-10 rounded-lg bg-[var(--accent)] px-3 text-sm font-semibold text-[var(--accent-ink)]">Importar lista de un proveedor</button>
              </div>
            </div>
            <div>
              <h2 className="mb-3 text-base font-semibold text-[var(--ink)]">Para atender</h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <button type="button" onClick={() => setPageTab('prices')} className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4 text-left transition-colors hover:bg-[var(--surface-2)]">
                  <span className="text-sm font-semibold text-[var(--ink)]">Lista de precios</span>
                  <span className="mt-2 block text-2xl font-semibold tabular-nums text-[var(--ink)]">{items.length} <span className="text-sm font-normal text-[var(--ink-muted)]">productos</span></span>
                  <span className="mt-1 block text-xs text-[var(--ink-muted)]">{adviceSummary.review + adviceSummary.critical} precios para revisar · {adviceSummary.missing} sin costo</span>
                </button>
                <button type="button" onClick={() => setPageTab('providers')} className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4 text-left transition-colors hover:bg-[var(--surface-2)]">
                  <span className="text-sm font-semibold text-[var(--ink)]">Proveedores</span>
                  <span className="mt-2 block text-2xl font-semibold tabular-nums text-[var(--ink)]">{supplierLists.filter(supplierList => supplierList.enabled).length} <span className="text-sm font-normal text-[var(--ink-muted)]">listas activas</span></span>
                  <span className="mt-1 block text-xs text-[var(--ink-muted)]">{suppliers.length} proveedores en tu agenda</span>
                </button>
                <button type="button" onClick={() => setPageTab('orders')} className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4 text-left transition-colors hover:bg-[var(--surface-2)]">
                  <span className="text-sm font-semibold text-[var(--ink)]">Encargos</span>
                  <span className="mt-2 block text-2xl font-semibold tabular-nums text-[var(--ink)]">{openSupplierRoundCount} <span className="text-sm font-normal text-[var(--ink-muted)]">tandas abiertas</span></span>
                  <span className="mt-1 block text-xs text-[var(--ink-muted)]">{pendingSupplierPayments.length} pagos pendientes · {formatCurrency(pendingSupplierPaymentTotal)}</span>
                </button>
              </div>
            </div>
            {supplierLists.length > 0 && <section aria-label="Listas de proveedores" className="space-y-2">
              <h2 className="text-base font-semibold text-[var(--ink)]">Proveedores</h2>
              {supplierLists.map(supplierList => {
                const supplier = suppliers.find(item => item.id === supplierList.supplierId);
                const pricingSummary = supplierPricingSummaries[supplierList.id];
                const margin = pricingSummary?.averageMarginPercent;
                return <article key={supplierList.id} className="flex flex-col gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-semibold text-[var(--ink)]">{supplierNameByListId.get(supplierList.id) ?? 'Proveedor'}</p>
                    <p className="mt-1 text-sm text-[var(--ink-muted)]">
                      {supplierList.productIds.length} productos · margen medio {margin === null || margin === undefined ? 'sin definir' : `${margin.toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`}
                      {' · '}cotización {supplier?.catalogExchangeRate?.toLocaleString('es-AR') ?? 'sin definir'}
                      {' · '}{formatSupplierImportDate(pricingSummary?.lastImportedAt ?? null)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                    <span className="text-sm font-medium text-[var(--ink-muted)]">{supplierList.enabled ? 'Activa · por pedido' : 'Pausada'}</span>
                    <button type="button" onClick={() => openSupplierEditor(supplierList.supplierId)} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">Seguir importando</button>
                  </div>
                </article>;
              })}
            </section>}
          </section>}
          {displayMode === 'page' && pageTab === 'orders' && <section role="tabpanel" aria-label="Encargos" className="space-y-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div><h2 className="text-xl font-semibold text-[var(--ink)]">Encargos</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">“Por pedido” describe cómo conseguís un producto; una tanda de encargos reúne pedidos de varios revendedores para comprar al proveedor al cierre.</p></div>
              {supplierLists.length > 0 && <button type="button" onClick={() => setPageTab('providers')} className="min-h-10 self-start rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">Abrir tanda de pedidos</button>}
            </div>
            {supplierLists.length === 0 ? <div className="rounded-xl border border-dashed border-[var(--line)] p-6 text-center">
              <p className="font-semibold text-[var(--ink)]">No hay encargos abiertos</p>
              <p className="mt-1 text-sm text-[var(--ink-muted)]">Cuando abras uno, tus revendedores piden hasta la hora de cierre y vos hacés un solo pedido al proveedor.</p>
              <button type="button" onClick={() => setPageTab('providers')} className="mt-4 min-h-10 rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-ink)]">Cargar lista de proveedor</button>
            </div> : <div className="space-y-4">{supplierLists.map(supplierList => {
              const supplier = suppliers.find(item => item.id === supplierList.supplierId);
              return <section key={supplierList.id} aria-label={`Encargos de ${supplier?.name ?? 'proveedor'}`} className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4">
                <h3 className="mb-3 text-base font-semibold text-[var(--ink)]">{supplier?.name ?? 'Proveedor'}</h3>
                <SupplierOrderRoundManager supplierListId={supplierList.id} supplierName={supplier?.name ?? 'Proveedor'} supplierPhone={supplier?.phone ?? ''} canWrite={canWrite}/>
              </section>;
            })}</div>}
          </section>}
          {displayMode === 'page' && pageTab === 'super-offers' && list && <section role="tabpanel" aria-label="Súper ofertas"><SuperOffersManager list={list} products={products} items={items} canWrite={canWrite}/></section>}
          {displayMode === 'page' && pageTab === 'providers' && <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div><h2 className="text-xl font-semibold text-[var(--ink)]">Proveedores</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">Cargá una lista y ofrecé sus productos por pedido, sin tener stock.</p></div>
            <Link to="/proveedores" className="inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">Nuevo proveedor</Link>
          </header>}
          <button
            type="button"
            onClick={() => setSettingsExpanded((current) => !current)}
            aria-expanded={settingsExpanded}
            className={cn('flex shrink-0 items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-left dark:border-slate-800 dark:bg-slate-900 sm:rounded-2xl sm:p-4', displayMode === 'page' && 'hidden')}
          >
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 dark:text-white sm:text-base">Configuración y asistente</p>
              <p className="mt-0.5 truncate text-xs font-semibold text-slate-500 dark:text-slate-400">
                {discount}% de descuento · {adviceSummary.review + adviceSummary.critical + adviceSummary.missing} alertas · {publicEnabled ? 'Publicado' : 'Oculto'}
              </p>
            </div>
            <ChevronDown className={cn('shrink-0 text-slate-500 transition-transform', settingsExpanded && 'rotate-180')} size={20} aria-hidden="true" />
          </button>

          {(displayMode === 'page' ? pageTab === 'settings' : settingsExpanded) && (
          <section role={displayMode === 'page' ? 'tabpanel' : undefined} aria-label={displayMode === 'page' ? 'Ajustes' : undefined} data-testid="reseller-settings" className="space-y-0 text-[var(--ink)]">
            <section aria-labelledby="reseller-settings-publication-title" className="grid gap-5 border-b border-[var(--line)] py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-12">
              <div>
                <h3 id="reseller-settings-publication-title" className="text-base font-bold">Publicación y acceso</h3>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">Quién puede ver la pestaña Revendedores de tu catálogo.</p>
              </div>
              <div className="divide-y divide-[var(--line)]">
                <div className="flex min-h-16 items-center justify-between gap-4 py-3">
                  <div><p className="text-sm font-semibold">Catálogo para revendedores publicado</p><p className="mt-0.5 text-xs text-[var(--ink-muted)]">Si lo apagás, la pestaña deja de verse.</p></div>
                  <button type="button" role="switch" aria-checked={publicEnabled} aria-label="Catálogo para revendedores publicado" disabled={!canWrite} onClick={() => handlePublicEnabledChange(!publicEnabled)} className={cn('relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-50', publicEnabled ? 'bg-[var(--success-ink)]' : 'bg-[var(--line-strong)]')}>
                    <span aria-hidden="true" className={cn('absolute top-1 size-4 rounded-full bg-[var(--surface-1)] transition-all', publicEnabled ? 'right-1' : 'left-1')} />
                  </button>
                </div>
                <div className="flex min-h-16 items-center justify-between gap-4 py-3">
                  <div><p className="text-sm font-semibold">Código de acceso</p><p className="mt-0.5 text-xs text-[var(--ink-muted)]">{list?.accessCodeConfigured ? 'Configurado. Se lo pasás a cada revendedor.' : 'Todavía no está configurado.'}</p></div>
                  <button type="button" disabled={!canWrite} onClick={() => setAccessCodeDialogOpen(true)} className="min-h-9 shrink-0 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-50">Cambiar código</button>
                </div>
                <div className="flex min-h-16 items-center justify-between gap-4 py-3">
                  <div><p className="text-sm font-semibold">Lista en PDF</p><p className="mt-0.5 text-xs text-[var(--ink-muted)]">Para mandar por WhatsApp a quien no usa el catálogo.</p></div>
                  <div className="flex shrink-0 gap-2"><button type="button" onClick={() => { setPageTab('prices'); setPdfExportOpen(true); }} disabled={items.length === 0} className="min-h-9 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-50">Exportar</button></div>
                </div>
              </div>
            </section>

            <section aria-labelledby="reseller-settings-category-title" className="grid gap-5 border-b border-[var(--line)] py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-12">
              <div>
                <h3 id="reseller-settings-category-title" className="text-base font-bold">Organización del catálogo</h3>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">Elegí si los revendedores ven todo junto o navegan por tus categorías de la tienda.</p>
              </div>
              <div className="space-y-4">
                <div role="group" aria-label="Modo de categorías para revendedores" className="flex flex-wrap gap-2">
                  {([['all', 'Todo junto'], ['categories', 'Por categorías']] as const).map(([mode, label]) => <button key={mode} type="button" aria-pressed={resellerCategorySettings.mode === mode} disabled={!canWrite} onClick={() => setResellerCategorySettings(current => ({ ...current, mode }))} className={cn('min-h-10 rounded-lg border px-3 text-sm font-semibold', resellerCategorySettings.mode === mode ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'border-[var(--line)] text-[var(--ink-muted)]')}>{label}</button>)}
                </div>
                {resellerCategorySettings.mode === 'categories' && <>
                  <p className="text-xs text-[var(--ink-muted)]">Elegí las categorías que se muestran y ordenalas. Los productos sin una de estas categorías quedan en Todos.</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {categories.map(category => <label key={category.id} className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm">
                      <input type="checkbox" checked={resellerCategorySettings.categoryIds.includes(category.id)} disabled={!canWrite} onChange={() => setResellerCategorySettings(current => ({ ...current, categoryIds: current.categoryIds.includes(category.id) ? current.categoryIds.filter(id => id !== category.id) : [...current.categoryIds, category.id] }))} className="size-4 accent-[var(--accent)]" />
                      <span className="min-w-0 flex-1 truncate">{category.name}</span>
                    </label>)}
                  </div>
                  {resellerCategorySettings.categoryIds.length > 0 && <div className="space-y-2">
                    <p className="text-xs font-semibold text-[var(--ink-muted)]">Orden visible</p>
                    {resellerCategorySettings.categoryIds.map((categoryId, index) => <div key={categoryId} className="flex min-h-10 items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 text-sm">
                      <span className="min-w-0 flex-1 truncate">{categories.find(category => category.id === categoryId)?.name ?? 'Categoría'}</span>
                      <button type="button" aria-label={`Mover ${categories.find(category => category.id === categoryId)?.name ?? 'categoría'} hacia arriba`} disabled={!canWrite || index === 0} onClick={() => setResellerCategorySettings(current => { const next = [...current.categoryIds]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return { ...current, categoryIds: next }; })} className="grid size-8 place-items-center rounded-md border border-[var(--line)] disabled:opacity-40">↑</button>
                      <button type="button" aria-label={`Mover ${categories.find(category => category.id === categoryId)?.name ?? 'categoría'} hacia abajo`} disabled={!canWrite || index === resellerCategorySettings.categoryIds.length - 1} onClick={() => setResellerCategorySettings(current => { const next = [...current.categoryIds]; [next[index], next[index + 1]] = [next[index + 1], next[index]]; return { ...current, categoryIds: next }; })} className="grid size-8 place-items-center rounded-md border border-[var(--line)] disabled:opacity-40">↓</button>
                    </div>)}
                  </div>}
                  <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={resellerCategorySettings.showOtherProducts} disabled={!canWrite} onChange={event => setResellerCategorySettings(current => ({ ...current, showOtherProducts: event.target.checked }))} className="mt-1 size-4 accent-[var(--accent)]" /><span>Mostrar también “Otros productos”</span></label>
                </>}
                {!catalogConfig && <p role="note" className="text-xs text-amber-700 dark:text-amber-300">Configurá primero el catálogo público para guardar esta organización.</p>}
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" onClick={() => void saveResellerCatalogSettings()} disabled={!canWrite || !catalogConfig || catalogCategorySaveStatus === 'saving'} className="min-h-10 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">{catalogCategorySaveStatus === 'saving' ? 'Guardando…' : 'Guardar organización'}</button>
                  <p role="status" className="text-xs text-[var(--ink-muted)]">{catalogCategorySaveStatus === 'error' ? 'No se pudo guardar.' : catalogCategorySaveStatus === 'saved' ? 'Cambios guardados.' : ''}</p>
                </div>
              </div>
            </section>

            <section aria-labelledby="reseller-settings-buying-policy-title" className="grid gap-5 border-b border-[var(--line)] py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-12">
              <div>
                <h3 id="reseller-settings-buying-policy-title" className="text-base font-bold">Cómo comprar</h3>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">Estas condiciones se muestran en el catálogo para revendedores antes de pedir.</p>
              </div>
              <label className="block">
                <span className="sr-only">Condiciones de compra para revendedores</span>
                <textarea
                  aria-label="Condiciones de compra para revendedores"
                  data-testid="reseller-buying-policy-input"
                  rows={8}
                  maxLength={5000}
                  value={buyingPolicy}
                  disabled={!canWrite}
                  onChange={event => setBuyingPolicy(event.target.value)}
                  className="min-h-48 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 text-sm leading-relaxed text-[var(--ink)] disabled:opacity-50"
                />
              </label>
            </section>

            <section aria-labelledby="reseller-settings-prices-title" className="grid gap-5 border-b border-[var(--line)] py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-12">
              <div>
                <h3 id="reseller-settings-prices-title" className="text-base font-bold">Precios</h3>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">Cómo se calcula el precio para revendedores y cuándo te avisamos que conviene revisarlo.</p>
              </div>
              <div className="divide-y divide-[var(--line)]">
                <div className="flex min-h-16 items-center justify-between gap-4 py-3">
                  <div><p className="text-sm font-semibold">Descuento general</p><p className="mt-0.5 text-xs text-[var(--ink-muted)]">Sobre tu precio minorista. Cada producto puede tener otro.</p></div>
                  <div className="flex shrink-0 items-center gap-1 rounded-lg bg-[var(--surface-2)] p-1"><button type="button" aria-label="Bajar descuento general" disabled={!canWrite || discount <= 0} onClick={() => setDiscount(value => Math.max(0, value - 1))} className="size-8 rounded-md text-lg font-semibold text-[var(--ink)] disabled:opacity-40">−</button><span className="min-w-14 text-center text-sm font-bold tabular-nums">{discount} %</span><button type="button" aria-label="Subir descuento general" disabled={!canWrite || discount >= 100} onClick={() => setDiscount(value => Math.min(100, value + 1))} className="size-8 rounded-md text-lg font-semibold text-[var(--ink)] disabled:opacity-40">+</button></div>
                </div>
                <div className="flex min-h-16 items-center justify-between gap-4 py-3">
                  <div><p className="text-sm font-semibold">Tu margen mínimo</p><p className="mt-0.5 text-xs text-[var(--ink-muted)]">Si un precio te deja menos, aparece en «Para revisar».</p></div>
                  <div className="flex shrink-0 items-center gap-1 rounded-lg bg-[var(--surface-2)] p-1"><button type="button" aria-label="Bajar margen mínimo" disabled={!canWrite || minimumProfitMarginPercent <= 0} onClick={() => setMinimumProfitMarginPercent(value => Math.max(0, value - 1))} className="size-8 rounded-md text-lg font-semibold text-[var(--ink)] disabled:opacity-40">−</button><span className="min-w-14 text-center text-sm font-bold tabular-nums">{minimumProfitMarginPercent} %</span><button type="button" aria-label="Subir margen mínimo" disabled={!canWrite || minimumProfitMarginPercent >= 95} onClick={() => setMinimumProfitMarginPercent(value => Math.min(95, value + 1))} className="size-8 rounded-md text-lg font-semibold text-[var(--ink)] disabled:opacity-40">+</button></div>
                </div>
                <div className="flex min-h-16 items-center justify-between gap-4 py-3">
                  <div><p className="text-sm font-semibold">Descuento atractivo</p><p className="mt-0.5 text-xs text-[var(--ink-muted)]">Lo mínimo que el revendedor tiene que ahorrar para que le convenga.</p></div>
                  <div className="flex shrink-0 items-center gap-1 rounded-lg bg-[var(--surface-2)] p-1"><button type="button" aria-label="Bajar descuento atractivo" disabled={!canWrite || targetResellerDiscountPercent <= 0} onClick={() => setTargetResellerDiscountPercent(value => Math.max(0, value - 1))} className="size-8 rounded-md text-lg font-semibold text-[var(--ink)] disabled:opacity-40">−</button><span className="min-w-14 text-center text-sm font-bold tabular-nums">{targetResellerDiscountPercent} %</span><button type="button" aria-label="Subir descuento atractivo" disabled={!canWrite || targetResellerDiscountPercent >= 100} onClick={() => setTargetResellerDiscountPercent(value => Math.min(100, value + 1))} className="size-8 rounded-md text-lg font-semibold text-[var(--ink)] disabled:opacity-40">+</button></div>
                </div>
              </div>
            </section>

            <section aria-label="Asistente de márgenes" className="border-b border-[var(--line)] py-6">
              <ResellerMarginAssistant
                rules={marginRules}
                products={products}
                simulatorProducts={marginSimulatorProducts}
                impact={marginRulesImpact}
                targetResellerDiscountPercent={targetResellerDiscountPercent}
                canWrite={canWrite}
                saveStatus={marginRulesSaveStatus}
                onChange={setMarginRules}
                onApplyToList={() => requestMarginPriceApply(items.map(item => item.productId))}
              />
            </section>

            <section aria-labelledby="reseller-settings-minimum-title" className="grid gap-5 py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-12">
              <div>
                <h3 id="reseller-settings-minimum-title" className="text-base font-bold">Compra mínima</h3>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">Lo mínimo que tiene que pedir un revendedor. Cada encargo puede tener otro.</p>
              </div>
              <div className="space-y-4">
                <div role="group" aria-label="Tipo de compra mínima" className="flex w-fit max-w-full flex-wrap gap-1 rounded-lg bg-[var(--surface-2)] p-1">
                  {([['none', 'Sin mínimo'], ['amount', 'Monto'], ['quantity', 'Cantidad'], ['both', 'Monto y cantidad']] as const).map(([rule, label]) => <button key={rule} type="button" aria-pressed={minimumRule === rule} disabled={!canWrite} onClick={() => setMinimumRule(rule)} className={cn('min-h-9 rounded-md px-3 text-xs font-semibold', minimumRule === rule ? 'bg-[var(--surface-1)] text-[var(--ink)] shadow-sm' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]')}>{label}</button>)}
                </div>
                {['amount', 'both'].includes(minimumRule) && <label className="block max-w-xs"><span className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Monto mínimo</span><MoneyInput min="0" value={minimumOrderAmount} disabled={!canWrite} onChange={event => setMinimumOrderAmount(Math.max(0, Number(event.target.value)))} className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface-2)] py-2 pr-3 text-sm text-[var(--ink)]" /></label>}
                {['quantity', 'both'].includes(minimumRule) && <label className="block max-w-xs"><span className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">Unidades mínimas</span><NumberField min="0" integer value={minimumOrderQuantity} disabled={!canWrite} onChange={event => setMinimumOrderQuantity(Math.max(0, Math.floor(Number(event.target.value))))} className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--ink)]" /></label>}
                <p role="status" aria-live="polite" className="text-xs font-semibold text-[var(--ink-muted)]">{settingsSaveStatus === 'saving' ? 'Guardando cambios…' : settingsSaveStatus === 'error' ? 'No se pudieron guardar los cambios.' : 'Cambios guardados'}</p>
              </div>
            </section>
          </section>
          )}          <details role={displayMode === 'page' ? 'tabpanel' : undefined} aria-label={displayMode === 'page' ? 'Proveedores' : undefined} open={displayMode === 'page' ? pageTab === 'providers' : undefined} className={cn('group shrink-0 rounded-xl border border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/20 sm:rounded-2xl', displayMode === 'page' && pageTab !== 'providers' && 'hidden')}>
            <summary className={cn('flex cursor-pointer list-none items-center justify-between gap-3 p-3 sm:p-4 [&::-webkit-details-marker]:hidden', displayMode === 'page' && editingSupplierId && 'hidden')}>
              <div className="flex min-w-0 items-center gap-2">
                <Building2 className="shrink-0 text-amber-700 dark:text-amber-300" size={20} />
                <div className="min-w-0">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white sm:text-base">Listas por proveedor</h4>
                  <p className="truncate text-xs font-semibold text-amber-800 dark:text-amber-200">
                    {supplierLists.filter((supplierList) => supplierList.enabled).length} activas · publicá productos por pedido con un click
                  </p>
                </div>
              </div>
              <ChevronDown className="shrink-0 text-amber-700 transition-transform group-open:rotate-180 dark:text-amber-300" size={20} aria-hidden="true" />
            </summary>
            <div className={cn('max-h-[min(60dvh,34rem)] space-y-3 overflow-y-auto border-t border-amber-200 p-3 dark:border-amber-900 sm:p-4', displayMode === 'page' && 'max-h-none overflow-visible')}>
              <p className={cn('text-sm leading-relaxed text-amber-950 dark:text-amber-100', displayMode === 'page' && editingSupplierId && 'hidden')}>
                Armá una lista con los productos que conseguís en cada proveedor. Al habilitarla, todos se publican como “Por pedido”; al pausarla, se ocultan sin perder la selección.
              </p>
              {visibleSuppliers.filter(supplier => displayMode !== 'page' || !editingSupplierId || supplier.id === editingSupplierId).map((supplier) => {
                const supplierList = supplierListBySupplierId.get(supplier.id);
                const editing = editingSupplierId === supplier.id;
                return (
                  <article key={supplier.id} className="rounded-xl border border-amber-200 bg-white p-3 dark:border-amber-900 dark:bg-slate-900">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="truncate font-bold text-slate-900 dark:text-white">{supplier.name}</p>
                        <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                          {supplierList?.productIds.length ?? 0} producto{supplierList?.productIds.length === 1 ? '' : 's'} · {supplierList?.enabled ? 'Visible por pedido' : 'Pausada'}
                          {!supplier.isActive && ' · Proveedor inactivo'}
                        </p>
                      </div>
                      {!(displayMode === 'page' && editing) && <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] gap-2 sm:flex">
                        <button
                          type="button"
                          onClick={() => openSupplierEditor(supplier.id)}
                          disabled={!canWrite || supplierSaving}
                          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          {displayMode === 'page' ? 'Importar lista' : supplierList ? 'Editar productos' : 'Crear lista'}
                        </button>
                        <button
                          type="button"
                          onClick={() => supplierList && void handleToggleSupplierList(supplierList)}
                          disabled={!canWrite || supplierSaving || !supplierList || supplierList.productIds.length === 0}
                          aria-pressed={supplierList?.enabled ?? false}
                          className={cn(
                            'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-40',
                            supplierList?.enabled ? 'bg-slate-600 hover:bg-slate-700' : 'bg-emerald-700 hover:bg-emerald-800',
                          )}
                        >
                          <Power size={14} />
                          {supplierList?.enabled ? 'Pausar' : 'Habilitar'}
                        </button>
                        <details className="group relative">
                          <summary aria-label={`Más acciones para ${supplier.name}`} className="flex size-9 cursor-pointer list-none items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 [&::-webkit-details-marker]:hidden dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
                            <MoreHorizontal size={18} aria-hidden="true" />
                          </summary>
                          <div className="absolute right-0 top-full z-30 mt-1 w-56 rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-1 shadow-xl">
                            <button
                              type="button"
                              data-testid={`remove-supplier-import-${supplier.id}`}
                              disabled={!canWrite || !supplierList || supplierList.productIds.length === 0 || removalBusy}
                              onClick={(event) => {
                                event.currentTarget.closest('details')?.removeAttribute('open');
                                if (supplierList) void openSupplierRemoval(supplierList, supplier.name);
                              }}
                              className="min-h-11 w-full rounded-lg px-3 text-left text-sm font-semibold text-[var(--danger-ink)] hover:bg-[var(--danger-surface)] disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              Quitar productos importados…
                            </button>
                          </div>
                        </details>
                      </div>}
                    </div>

                    {editing && (
                      <div className="mt-3 space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                        <section aria-label="Importar lista del proveedor" className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 dark:border-indigo-900 dark:bg-indigo-950/20">
                          {displayMode === 'page' && <div className="flex flex-wrap items-center justify-between gap-2">
                            <h5 className="text-sm font-bold text-[var(--ink)]">{supplier.name} · Importar lista</h5>
                            <button type="button" onClick={() => void sanitizeExistingSupplierNames()} disabled={!canWrite || supplierSaving || supplierNameCleanupBusy} className="min-h-9 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-50">{supplierNameCleanupBusy ? 'Limpiando nombres…' : 'Limpiar códigos de nombres'}</button>
                            <button type="button" onClick={() => void scanExistingSupplierPhotos()} disabled={!canWrite || supplierSaving || Boolean(supplierPhotoOcrProgress) || supplierDraftProductIds.length === 0} className="min-h-9 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-50">Analizar fotos importadas</button>
                            <button type="button" onClick={() => setEditingSupplierId(null)} className="min-h-9 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)]">Volver a proveedores</button>
                          </div>}
                          {displayMode === 'page' && supplierPhotoBrandFlaggedProducts.length > 0 && <section role="status" aria-label="Fotos con marca del proveedor" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
                            <p className="font-bold">{supplierPhotoBrandFlaggedProducts.length} producto{supplierPhotoBrandFlaggedProducts.length === 1 ? '' : 's'} con fotos marcadas del proveedor</p>
                            {supplierPhotoBrandFlaggedProducts.map(product => <p key={product.id} className="font-medium">{product.name} · {Math.max(1, Number(product.customFields?.supplierPhotoBrandFlaggedCount) || 1)} {Number(product.customFields?.supplierPhotoBrandFlaggedCount) === 1 ? 'foto' : 'fotos'}</p>)}
                          </section>}
                          {displayMode === 'page' && <nav aria-label="Pasos para importar" className="grid grid-cols-3 gap-2">
                            {([
                              [1, 'Importar'],
                              [2, 'Precios'],
                              [3, 'Revisar'],
                            ] as const).map(([step, label]) => <button key={step} type="button" aria-current={supplierImportStep === step ? 'step' : undefined} disabled={step > 1 && supplierImportRows.length === 0} onClick={() => setSupplierImportStep(step)} className={cn('min-h-10 rounded-lg border px-2 text-xs font-semibold', supplierImportStep === step ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]' : 'border-[var(--line)] bg-[var(--surface-1)] text-[var(--ink-muted)] disabled:opacity-50')}>
                              <span className="mr-1 tabular-nums">{step}.</span>{' '}{label}
                            </button>)}
                          </nav>}
                          {supplierRivaCatalogSource && <p role="status" className="rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 py-2 text-xs font-semibold text-[var(--ink)]">Origen: Catálogo de {supplierRivaCatalogSource.businessName}. Solo se usan los productos y datos visibles públicamente.</p>}
                          <div hidden={displayMode === 'page' && supplierImportStep !== 1} className="space-y-3">
                          <div>
                            <h5 className="text-sm font-bold text-slate-900 dark:text-white">Importar lista del proveedor</h5>
                            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">Importá una planilla, PDF, captura/foto o enlace HTTPS. Revisá los productos y costos antes de agregarlos.</p>
                          </div>
                          {displayMode === 'page' && <div role="group" aria-label="Forma de importar" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                            {([
                              ['link', 'Enlace'],
                              ['extension', 'Extensión de Chrome'],
                              ['pdf', 'PDF'],
                              ['spreadsheet', 'Planilla'],
                              ['photo', 'Fotos'],
                            ] as const).map(([sourceType, label]) => <button key={sourceType} type="button" aria-pressed={supplierImportSourceType === sourceType} onClick={() => setSupplierImportSourceType(sourceType)} className={cn('min-h-10 rounded-lg border px-2 text-sm font-semibold', supplierImportSourceType === sourceType ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]' : 'border-[var(--line)] bg-[var(--surface-1)] text-[var(--ink-muted)]')}>
                              {label}
                            </button>)}
                          </div>}
                          {displayMode === 'page' && supplierImportSourceType === 'extension' && <section className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] p-3 text-sm text-[var(--ink)]"><p>Con la tienda abierta en Chrome, abrí la extensión RivaStock y elegí «Importar productos de esta página». Al terminar, RivaStock recibirá la captura en esta pantalla para revisarla.</p><a href="/downloads/rivastock-facebook.zip" download="rivastock-facebook.zip" className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]"><Download size={16}/>Instalar o actualizar la extensión</a>{supplierExtensionStatus && <p role="status" className="text-xs text-[var(--ink-muted)]">{supplierExtensionStatus}</p>}</section>}
                          {(displayMode !== 'page' || (supplierImportSourceType !== 'link' && supplierImportSourceType !== 'extension')) && <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-indigo-300 bg-white px-3 text-sm font-semibold text-indigo-800 dark:border-indigo-800 dark:bg-slate-950 dark:text-indigo-200">
                            <input aria-label="Elegir archivo del proveedor" type="file" accept={displayMode !== 'page' ? '.xlsx,.xls,.csv,.pdf,image/jpeg,image/png,image/webp,application/pdf' : supplierImportSourceType === 'pdf' ? '.pdf,application/pdf' : supplierImportSourceType === 'spreadsheet' ? '.xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'image/jpeg,image/png,image/webp'} disabled={!canWrite || supplierSaving || supplierImportReading} onChange={event => { void handleSupplierImportFile(event.target.files?.[0]); event.currentTarget.value = ''; }} className="sr-only" />
                            {supplierImportFileName || (displayMode === 'page' ? `Elegir ${supplierImportSourceType === 'photo' ? 'fotos' : supplierImportSourceType}` : 'Elegir archivo')}
                          </label>}
                          {(displayMode !== 'page' || supplierImportSourceType === 'link') && <div className="flex flex-col gap-2 sm:flex-row"><input aria-label="Enlace HTTPS del proveedor" type="url" inputMode="url" value={supplierImportPageUrl} onChange={event => setSupplierImportPageUrl(event.target.value)} placeholder="https://proveedor.com/lista" disabled={!canWrite || supplierImportReading} className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"/><button type="button" onClick={() => void handleSupplierImportPage()} disabled={!canWrite || supplierImportReading || !supplierImportPageUrl.trim()} className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-bold disabled:opacity-50 dark:border-slate-700 dark:text-white">Leer enlace</button></div>}
                          {supplierImportSourceType !== 'extension' && <p className="text-[11px] text-slate-500">{supplierImportSourceType === 'link' ? 'El enlace se consulta desde el servidor, sin cookies. Tocá cada producto para elegir una foto o recortar una parte de la captura.' : 'Los datos del proveedor se procesan para preparar la lista.'}</p>}
                          {supplierImportSourceType === 'photo' && <p className="text-[11px] text-slate-500">Las capturas se leen en este navegador con OCR en español; la imagen no se envía al servicio de OCR.</p>}
                          {supplierImportReading && supplierImportProgress && <p role="status" className="text-xs font-semibold text-indigo-800 dark:text-indigo-200">Leyendo página {supplierImportProgress.page} de {supplierImportProgress.total}…</p>}
                          {supplierImportProgress?.warning && <p role="status" className="text-xs font-semibold text-amber-800 dark:text-amber-200">{supplierImportProgress.warning}</p>}
                          </div>
                          {supplierNameCleanupNotice && <p role="status" className="rounded-lg bg-[var(--surface-2)] p-3 text-xs font-semibold text-[var(--ink)]">{supplierNameCleanupNotice}</p>}
                          {supplierPhotoOcrProgress && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--surface-2)] p-3 text-xs font-semibold text-[var(--ink)]"><p role="status">Analizando fotos: {supplierPhotoOcrProgress.done} de {supplierPhotoOcrProgress.total}. Podés seguir usando la pantalla.</p><button type="button" onClick={cancelSupplierPhotoAnalysis} className="min-h-9 rounded-lg border border-[var(--line)] px-3 font-semibold">Cancelar análisis</button></div>}
                          {supplierPhotoOcrNotice && <p role="status" className="rounded-lg bg-[var(--surface-2)] p-3 text-xs font-semibold text-[var(--ink)]">{supplierPhotoOcrNotice}{supplierPhotoOcrFailures > 0 && !supplierPhotoOcrNotice.includes('no se pudieron revisar') ? ` ${supplierPhotoOcrFailures} fotos no se pudieron analizar.` : ''}</p>}
                          {supplierImportRows.length > 0 && <>
                            {supplierImportCurrency && <div className="grid gap-2 rounded-lg bg-[var(--surface-2)] p-3 text-sm text-[var(--ink)]"><p className="font-semibold">Moneda de origen: {supplierImportCurrency}.</p>{supplierImportRateNotice && <p aria-live="polite" className="text-xs text-[var(--ink-muted)]">{supplierImportRateNotice}</p>}{supplierImportCurrency.toUpperCase() === 'USD' && <label className="max-w-sm text-xs font-semibold">Cotización USD → ARS
                              <input aria-label="Cotización USD a pesos" type="number" min="0.01" step="0.01" value={supplierImportUsdRate || ''} onChange={event => { const rate = Math.max(0, Number(event.target.value) || 0); setSupplierImportUsdRate(rate); try { if (rate > 0) localStorage.setItem('rivastock:supplier-import-usd-rate', String(rate)); } catch { /* Browser storage is optional. */ } }} onBlur={event => { const rate = Number(event.currentTarget.value); if (rate > 0) void persistSupplierImportRate(rate); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" placeholder="Ingresá la cotización"/>
                              </label>}{supplierImportCurrency.toUpperCase() !== 'USD' && supplierImportCurrency.toUpperCase() !== 'ARS' && <p>Esta moneda todavía no se puede convertir de forma segura. La lista queda disponible para corregir los costos manualmente.</p>}</div>}
                            {displayMode === 'page' && supplierImportExample && <section aria-label="Ejemplo de precio" className="rounded-lg border border-[var(--line)] bg-[var(--surface-1)] p-3 text-sm">
                              <p className="font-semibold text-[var(--ink)]">Ejemplo con {supplierImportExample.row.sourceCode ? `${supplierImportExample.row.sourceCode} · ` : ''}{supplierImportExample.row.name}</p>
                              <p className="mt-1 text-[var(--ink-muted)]">Te cuesta {formatCurrency(supplierImportExample.supplierCostLocal ?? 0)} · precio revendedor {formatCurrency(supplierImportExample.suggestedResellerPrice ?? 0)} · ganás {formatCurrency(supplierImportExample.suggestedProfit ?? 0)} · público sugerido {formatCurrency(supplierImportExample.suggestedSalePrice ?? 0)}</p>
                            </section>}
                            <div hidden={displayMode === 'page' && supplierImportStep !== 3} className="space-y-3">
                            <p className="text-sm font-bold text-slate-900 dark:text-white">{supplierImportRows.length} productos · {supplierImportCounts.new + supplierImportCounts.updated + supplierImportCounts.unchanged} listos · {supplierImportCounts.review} para revisar</p>
                            <p className="text-xs text-slate-600 dark:text-slate-300">{supplierImportCounts.new} nuevos · {supplierImportCounts.updated} actualizados · {supplierImportCounts.unchanged} sin cambios</p>
                            {supplierImportAiStatus && <p role="status" className="rounded-lg border border-[var(--line)] bg-[var(--surface-1)] p-3 text-xs font-semibold text-[var(--ink)]">{supplierImportAiStatus}</p>}
                            {supplierImportFilteredUncategorizedCount > 0 && <p role="status" className="rounded-lg border border-sky-300 bg-sky-50 p-3 text-sm font-semibold text-sky-950 dark:border-sky-900 dark:bg-sky-950/30 dark:text-sky-100">{supplierImportFilteredUncategorizedCount} producto{supplierImportFilteredUncategorizedCount === 1 ? '' : 's'} se importarán como “Sin categoría”. La categoría del proveedor se guarda como dato de origen.</p>}
                            {supplierImportCounts.no_price > 0 && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">{supplierImportCounts.no_price.toLocaleString('es-AR')} sin precio, no se importan.</p>}
                            <div className="flex flex-col gap-2 rounded-lg bg-[var(--surface-2)] p-3 text-xs text-[var(--ink)] sm:flex-row sm:items-center sm:justify-between">
                              <p>{supplierImportWithPhotoCount} con foto · {supplierImportWithoutPhotoCount} sin foto</p>
                              <label className="flex min-h-10 cursor-pointer items-center gap-2 font-semibold">
                                <input type="checkbox" checked={supplierImportOnlyPhotos} onChange={event => { setSupplierImportOnlyPhotos(event.target.checked); setSupplierImportPage(0); }} className="size-4 accent-[var(--brand)]"/>
                                Solo con foto
                              </label>
                            </div>
                            <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_auto]">
                              <input aria-label="Buscar productos importados" value={supplierImportSearch} onChange={event => { setSupplierImportSearch(event.target.value); setSupplierImportPage(0); }} placeholder="Buscar producto o código" className="min-h-10 min-w-0 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"/>
                              <select aria-label="Filtrar por categoría importada" value={supplierImportCategoryFilter} onChange={event => { setSupplierImportCategoryFilter(event.target.value); setSupplierImportPage(0); }} className="min-h-10 min-w-0 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"><option value="">Todas las categorías</option>{[...new Set(supplierImportRows.map(row => row.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map(category => <option key={category} value={category}>{category}</option>)}</select>
                            </div>
                            <button type="button" data-testid="supplier-import-add-filtered" onClick={() => void handleAddSupplierImportBatch()} disabled={!canWrite || supplierSaving || supplierImportReading || supplierImportIncludesTax === null || (supplierImportFilteredReadyCount === 0 && supplierImportFilteredExistingNoPriceCount === 0) || (supplierImportFilteredReadyCount > 0 && discount >= 100)} className={cn('min-h-11 w-full rounded-lg bg-emerald-700 px-3 text-sm font-bold text-white disabled:opacity-50', displayMode === 'page' && 'sticky bottom-2 z-20 shadow-sm')}>{supplierSaving ? `Agregando ${supplierImportBatchProgress?.done ?? 0} de ${supplierImportBatchProgress?.total ?? 0}…` : supplierImportFilteredReadyCount > 0 ? `Agregar los ${supplierImportFilteredReadyCount} listos${supplierImportOnlyPhotos ? ' con foto' : ''}${supplierImportFilterLabel ? ` de "${supplierImportFilterLabel}"` : ''}` : `Quitar ${supplierImportFilteredExistingNoPriceCount} sin precio de la lista`}</button>
                            {supplierImportBatchProgress && <div><progress aria-label="Progreso de importación" max={supplierImportBatchProgress.total || 1} value={supplierImportBatchProgress.done} className="h-2 w-full"/><p className="text-xs text-slate-600 dark:text-slate-300">{supplierImportBatchProgress.done} de {supplierImportBatchProgress.total}</p></div>}
                            {supplierImportPhotoProgress && <div><progress aria-label="Progreso de fotos" max={supplierImportPhotoProgress.total || 1} value={supplierImportPhotoProgress.done} className="h-2 w-full"/><p role="status" className="text-xs text-slate-600 dark:text-slate-300">Fotos {supplierImportPhotoProgress.done} de {supplierImportPhotoProgress.total}</p></div>}
                            {supplierImportPhotoFailures > 0 && <p role="status" className="text-xs font-semibold text-amber-800 dark:text-amber-200">{supplierImportPhotoFailures} foto{supplierImportPhotoFailures === 1 ? '' : 's'} {supplierImportPhotoFailures === 1 ? 'no se pudo copiar' : 'no se pudieron copiar'}. Podés reintentar la importación.</p>}
                            <div className="flex items-center justify-between text-xs"><span>Mostrando {supplierImportFiltered.length ? supplierImportPage * 50 + 1 : 0}–{Math.min((supplierImportPage + 1) * 50, supplierImportFiltered.length)} de {supplierImportFiltered.length}</span><span className="flex gap-2"><button type="button" disabled={supplierImportPage === 0} onClick={() => setSupplierImportPage(page => Math.max(0, page - 1))} className="min-h-9 rounded border px-2 disabled:opacity-40">Anterior</button><span className="self-center">{supplierImportPage + 1}/{supplierImportPageCount}</span><button type="button" disabled={supplierImportPage + 1 >= supplierImportPageCount} onClick={() => setSupplierImportPage(page => Math.min(supplierImportPageCount - 1, page + 1))} className="min-h-9 rounded border px-2 disabled:opacity-40">Siguiente</button></span></div>
                            </div>
                            <div hidden={displayMode === 'page' && supplierImportStep !== 2} className="space-y-3">
                            <label className="block max-w-sm text-xs font-semibold">¿Los precios incluyen IVA?
                              <select aria-label="Los precios incluyen IVA" value={supplierImportIncludesTax === null ? '' : String(supplierImportIncludesTax)} onChange={event => setSupplierImportIncludesTax(event.target.value === '' ? null : event.target.value === 'true')} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm dark:border-slate-700 dark:bg-slate-950">
                                <option value="">Elegí una opción</option><option value="true">Sí, con IVA</option><option value="false">No, sin IVA</option>
                              </select>
                            </label>
                            <section aria-label="Reglas de ganancia aplicadas" className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] p-3 text-sm text-[var(--ink)]">
                              <p className="font-semibold">Se aplican tus reglas guardadas de Revendedores → Ajustes.</p>
                              <p className="text-xs text-[var(--ink-muted)]">Costo del proveedor → escalón por costo → excepción por categoría o producto → redondeo de {marginRules.rounding === 'none' ? 'precio exacto' : `$${marginRules.rounding}`}. Podés ajustar un producto en el paso Revisar.</p>
                              <p className="text-xs text-[var(--ink-muted)]">{marginRules.tiers.map(tier => `${tier.maximumCost === null ? 'Más' : `Hasta ${formatCurrency(tier.maximumCost)}`}: ${tier.mode === 'percent' ? `${tier.value}%` : formatCurrency(tier.value)}`).join(' · ')}</p>
                            </section>
                            {supplierRivaCatalogSource && <section aria-label="Opciones del catálogo de RivaStock" className="space-y-3 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] p-3 text-sm text-[var(--ink)]">
                              <p className="font-semibold">El precio público del catálogo se usa como costo. El margen inicial es 0%, para ofrecerlo al mismo precio a los revendedores.</p>
                              <button type="button" onClick={() => setSupplierImportRows(current => current.map(row => ({ ...row, marginMode: 'percent', marginValue: 0, marginPercent: undefined })))} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold">Usar el mismo precio del catálogo · 0% de margen</button>
                              <label className="flex min-h-10 cursor-pointer items-center gap-2 font-semibold"><input type="checkbox" checked={supplierRivaCatalogShowInCatalog} onChange={event => setSupplierRivaCatalogShowInCatalog(event.target.checked)} className="size-4 accent-[var(--brand)]"/>Mostrar en mi catálogo público</label>
                            </section>}
                            {supplierImportSourceType !== 'link' && supplierImportSourceType !== 'extension' && <>
                              <button type="button" onClick={() => void handleReadSupplierImportWithAI()} disabled={!canWrite || supplierImportReading || supplierImportIncludesTax === null} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-indigo-700 px-3 text-sm font-bold text-white disabled:opacity-50"><Sparkles size={16}/>{supplierImportReading ? 'Leyendo con IA…' : 'Leer lista con IA'}</button>
                              {supplierImportAiStatus && <p role="status" className="text-xs font-semibold text-slate-700 dark:text-slate-200">{supplierImportAiStatus}</p>}
                              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">La IA revisa los datos del archivo con Codex en la central vinculada. Por ahora podés elegir cada foto o recortarla a mano.</p>
                            </>}
                            {displayMode === 'page' && <button type="button" onClick={() => setSupplierImportStep(3)} className="min-h-11 w-full rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-ink)]">Seguir: revisar</button>}
                            </div>
                            <div hidden={displayMode === 'page' && supplierImportStep !== 3} className="space-y-2" aria-label="Productos importados">
                              {supplierImportPageRows.map(entry => {
                                const row = entry.row;
                                const sourceImageUrl = getSupplierImportImageUrls(row, supplierImportPageUrl, Boolean(supplierRivaCatalogSource))[0] ?? null;
                                const hasReplacement = Boolean(supplierImportPhotoFiles[row.sourceRow]);
                                const activePhotoReview = getActiveSupplierPhotoReview(row.photoBrandReview, hasReplacement);
                                const photoReviewBlocks = isSupplierPhotoReviewBlocking(row.photoBrandReview, hasReplacement);
                                const hasPhoto = Boolean(hasReplacement || hasProductPhoto(entry.existingProduct) || (sourceImageUrl && !supplierImportPhotoFailedRows.includes(row.sourceRow)));
                                const previewCandidate = hasReplacement ? undefined : sourceImageUrl ?? entry.existingProduct?.imageUrl ?? entry.existingProduct?.images?.[0];
                                const previewUrl = hasPhoto && /^https?:\/\//i.test(previewCandidate ?? '') ? previewCandidate : null;
                                const rowStatus = activePhotoReview?.status === 'pending' ? 'Analizando foto'
                                  : activePhotoReview?.status === 'flagged' && !activePhotoReview.approved ? 'Con marca del proveedor'
                                    : activePhotoReview?.status === 'failed' && !activePhotoReview.approved ? 'No se pudo revisar'
                                      : activePhotoReview?.status === 'unreviewed' ? 'Foto sin revisar'
                                      : entry.action === 'no_price' ? 'Sin precio'
                                      : entry.action === 'review' ? 'Revisar' : hasPhoto ? 'Listo' : 'Sin foto';
                                const rowStatusClass = rowStatus === 'Con marca del proveedor' || rowStatus === 'Revisar'
                                  ? 'bg-rose-50 text-rose-700'
                                  : rowStatus === 'Sin precio' || rowStatus === 'Sin foto' || rowStatus === 'No se pudo revisar' || rowStatus === 'Foto sin revisar' ? 'bg-amber-50 text-amber-800'
                                    : rowStatus === 'Analizando foto' ? 'bg-[var(--surface-2)] text-[var(--ink-muted)]'
                                      : 'bg-[var(--surface-2)] text-[var(--ink-muted)]';
                                return <article key={row.sourceRow} className="rounded-lg border border-[var(--line)] bg-[var(--surface-1)] p-3">
                                  <details open={displayMode !== 'page'} className="group">
                                    <summary className="flex cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden">
                                  <div className="flex items-center gap-2 sm:w-24 sm:flex-col sm:items-start">
                                    {previewUrl && sourceImageUrl
                                      ? <SupplierImportPhotoPreview sourceUrl={sourceImageUrl} supplierUrl={supplierImportPageUrl} captureId={supplierExtensionCaptureId} file={supplierImportPhotoFiles[row.sourceRow]} isRivaCatalogSource={Boolean(supplierRivaCatalogSource)} onFailure={() => setSupplierImportPhotoFailedRows(current => current.includes(row.sourceRow) ? current : [...current, row.sourceRow])} />
                                      : previewUrl
                                        ? <img src={previewUrl} alt="" loading="lazy" className="size-14 shrink-0 rounded-lg object-cover"/>
                                        : <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] text-[10px] text-[var(--ink-muted)]">Sin foto</span>}
                                    <span role="status" aria-label={hasPhoto ? 'Producto con foto' : 'Producto sin foto'} className="text-[10px] font-semibold text-[var(--ink-muted)]">{hasPhoto ? 'Con foto' : 'Sin foto'}</span>
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm font-semibold text-[var(--ink)]">{row.name}</p>
                                    <p className="mt-1 text-xs text-[var(--ink-muted)]">{row.sourceCode || 'Sin código'}{row.brand ? ` · ${row.brand}` : ''} · {entry.supplierCostLocal === null ? 'Sin costo válido' : formatCurrency(entry.supplierCostLocal)} → {entry.suggestedSalePrice === null ? 'Sin precio sugerido' : formatCurrency(entry.suggestedSalePrice)}</p>
                                  {row.supplierPackCost && <p className="mt-1 text-xs text-[var(--ink-muted)]">Precio por bulto: {row.supplierPackCurrency === 'USD' ? 'USD ' : ''}{row.supplierPackCost.toLocaleString('es-AR', { maximumFractionDigits: 2 })}</p>}
                                  </div>
                                  <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold', rowStatusClass)}>{rowStatus}</span>
                                </summary>
                                <div className="mt-3 border-t border-[var(--line)] pt-3">
                                <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                                  <label className="text-[11px] font-semibold text-slate-500">Producto<input aria-label={`Producto de fila ${row.sourceRow}`} value={row.name} onChange={event => updateSupplierImportRow(row.sourceRow, { name: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"/></label>
                                  <label className="text-[11px] font-semibold text-slate-500">Categoría del proveedor<input aria-label={`Categoría del proveedor de fila ${row.sourceRow}`} value={row.category} onChange={event => updateSupplierImportRow(row.sourceRow, { category: event.target.value, targetCategoryId: undefined })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"/></label>
                                  {categories.length > 0 && <label className="text-[11px] font-semibold text-slate-500">Mi categoría<select aria-label={`Mi categoría para fila ${row.sourceRow}`} value={row.targetCategoryId ?? ''} onChange={event => { updateSupplierImportRow(row.sourceRow, { targetCategoryId: event.target.value || undefined }); setError(null); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"><option value="">Elegir categoría…</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>}
                                  <div><label className="text-[11px] font-semibold text-slate-500">Costo de origen{row.sourceCurrency ? ` (${row.sourceCurrency})` : ''}<input aria-label={`Costo de fila ${row.sourceRow}`} type="number" min="0" step="0.01" value={row.supplierCost ?? ''} onChange={event => updateSupplierImportRow(row.sourceRow, { supplierCost: event.target.value === '' ? null : Number(event.target.value) })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"/></label>{row.sourceCurrency?.toUpperCase() === 'USD' && <p className="mt-1 text-sm font-bold text-[var(--ink)]">Costo en pesos: {entry.supplierCostLocal === null ? '—' : formatCurrency(entry.supplierCostLocal)} <span className="text-xs font-normal text-[var(--ink-muted)]">(USD {row.supplierCost?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})</span></p>}</div>
                                  <label className="text-[11px] font-semibold text-slate-500">Excepción de ganancia
                                    <span className="mt-1 flex items-center gap-1">
                                      <select aria-label={`Tipo de ganancia fila ${row.sourceRow}`} value={row.marginMode ?? 'percent'} onChange={event => updateSupplierImportRow(row.sourceRow, { marginMode: event.target.value as 'percent' | 'fixed' })} className="min-h-10 rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"><option value="percent">%</option><option value="fixed">$</option></select>
                                      {row.marginMode === 'fixed' ? <MoneyInput aria-label={`Ganancia de fila ${row.sourceRow}`} min="0" value={row.marginValue ?? ''} placeholder="Según regla" onChange={event => updateSupplierImportRow(row.sourceRow, { marginPercent: undefined, marginValue: event.target.value === '' ? undefined : Math.max(0, Number(event.target.value) || 0) })} className="min-h-10 min-w-0 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white" />
                                        : <input aria-label={`Ganancia de fila ${row.sourceRow}`} type="number" min="0" step="0.1" value={row.marginValue ?? row.marginPercent ?? ''} placeholder="Según regla" onChange={event => updateSupplierImportRow(row.sourceRow, { marginPercent: undefined, marginValue: event.target.value === '' ? undefined : Math.max(0, Number(event.target.value) || 0), marginMode: 'percent' })} className="min-h-10 min-w-0 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white" />}
                                      {(row.marginValue !== undefined || row.marginPercent !== undefined) && <button type="button" aria-label={`Usar regla de ganancia fila ${row.sourceRow}`} onClick={() => updateSupplierImportRow(row.sourceRow, { marginPercent: undefined, marginValue: undefined })} className="min-h-10 shrink-0 rounded border border-slate-200 px-2 text-xs dark:border-slate-700">Regla</button>}
                                    </span>
                                  </label>
                                  <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 sm:col-span-2">Precio sugerido: {entry.suggestedSalePrice === null ? '—' : formatCurrency(entry.suggestedSalePrice)} · {entry.action === 'new' ? 'Nuevo' : entry.action === 'updated' ? 'Se actualizará' : entry.action === 'unchanged' ? 'Sin cambios' : entry.action === 'no_price' ? 'No se importa' : 'Para revisar'}</p>
                                  {entry.action === 'no_price' ? <p className="text-xs font-semibold text-amber-800 dark:text-amber-200 sm:col-span-2">No se importa porque no tiene precio, figura en $0 o el proveedor indica «Consultar».</p> : row.error && <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 sm:col-span-2">{row.error}</p>}
                                  {entry.action === 'review' && !row.error && <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 sm:col-span-2">Ingresá una cotización válida para convertir el costo.</p>}
                                  {activePhotoReview?.status === 'pending' && <p role="status" className="text-xs font-semibold text-[var(--ink-muted)] sm:col-span-2">Analizando la foto con OCR local…</p>}
                                  {activePhotoReview?.status === 'flagged' && <p role="note" className="text-xs font-semibold text-rose-700 dark:text-rose-300 sm:col-span-2">Con marca del proveedor: {activePhotoReview.matches.join(', ')}. Elegí otra foto o usala solo si confirmás que está bien.</p>}
                                  {activePhotoReview?.status === 'failed' && <p role="note" className="text-xs font-semibold text-amber-800 dark:text-amber-200 sm:col-span-2">No pudimos analizar esta foto. Elegí otra o revisala antes de usarla.</p>}
                                  {photoReviewBlocks && activePhotoReview && activePhotoReview.status !== 'pending' && <button type="button" onClick={() => setSupplierImportRows(current => current.map(item => item.sourceRow === row.sourceRow
                                    ? { ...item, photoBrandReview: { ...item.photoBrandReview, [hasReplacement ? 'replacement' : 'source']: { ...activePhotoReview, approved: true } } }
                                    : item))} className="min-h-10 rounded-lg border border-amber-500 px-3 text-xs font-bold text-amber-900 dark:text-amber-200 sm:col-span-2">Usar igual</button>}
                                  <div className="sm:col-span-2"><SupplierListPhotoPicker label={row.name || `fila ${row.sourceRow}`} selectedFile={supplierImportPhotoFiles[row.sourceRow]} screenshot={supplierImportScreenshot} disabled={!canWrite || supplierSaving || supplierImportReading} onSelect={file => handleSupplierPhotoSelect(row, file)}/></div>
                                </div>
                                </div>
                                  </details>
                                </article>;
                              })}
                            </div>
                          </>}
                        </section>
                        {supplierList && <SupplierOrderRoundManager supplierListId={supplierList.id} supplierName={supplier.name} supplierPhone={supplier.phone} canWrite={canWrite}/>}
                        {displayMode !== 'page' && (
                          <>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <div className="relative min-w-0 flex-1">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                            <input
                              type="search"
                              value={supplierProductSearch}
                              onChange={(event) => setSupplierProductSearch(event.target.value)}
                              placeholder="Buscar productos para este proveedor..."
                              className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-amber-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => list && onCreateProduct({
                              priceListId: list.id,
                              supplierId: supplier.id,
                              productIds: supplierDraftProductIds,
                            })}
                            disabled={!canWrite || supplierSaving}
                            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-white dark:text-slate-900"
                          >
                            <PackagePlus size={14} /> Crear para esta lista
                          </button>
                        </div>
                        <div className="grid max-h-60 gap-2 overflow-y-auto sm:grid-cols-2">
                          {supplierDraftProducts.map((product) => (
                            <label key={product.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 p-2.5 text-sm dark:border-slate-700">
                              <input
                                type="checkbox"
                                checked={supplierDraftProductIds.includes(product.id)}
                                disabled={!canWrite || supplierSaving}
                                onChange={() => toggleSupplierDraftProduct(product.id)}
                                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-700 focus:ring-amber-600"
                              />
                              <span className="min-w-0">
                                <span className="block truncate font-bold text-slate-800 dark:text-slate-100">{product.name}</span>
                                <span className="block text-xs text-slate-500">{product.category} · Stock: {product.stock}</span>
                                {product.customFields?.supplierPhotoBrandFlag === true && <span title={typeof product.customFields.supplierPhotoBrandEvidence === 'string' ? product.customFields.supplierPhotoBrandEvidence : undefined} className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                                  Con marca del proveedor · {Math.max(1, Number(product.customFields.supplierPhotoBrandFlaggedCount) || 1)} {Number(product.customFields.supplierPhotoBrandFlaggedCount) === 1 ? 'foto' : 'fotos'}
                                </span>}
                              </span>
                            </label>
                          ))}
                        </div>
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-xs font-semibold text-slate-500">
                            {supplierDraftProductIds.length} producto{supplierDraftProductIds.length === 1 ? '' : 's'} seleccionado{supplierDraftProductIds.length === 1 ? '' : 's'}
                          </p>
                          <div className="grid grid-cols-2 gap-2 sm:flex">
                            <button
                              type="button"
                              onClick={() => setEditingSupplierId(null)}
                              className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 dark:border-slate-700 dark:text-slate-300"
                            >
                              Cerrar
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveSupplierList()}
                              disabled={!canWrite || supplierSaving}
                              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-700 px-3 py-2 text-xs font-bold text-white hover:bg-amber-800 disabled:opacity-50"
                            >
                              {supplierSaving && <Loader2 size={14} className="animate-spin" />}
                              Guardar lista
                            </button>
                          </div>
                        </div>
                          </>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
              {visibleSuppliers.length === 0 && (
                <p className="rounded-xl border border-dashed border-amber-300 p-4 text-center text-sm font-semibold text-amber-900 dark:border-amber-800 dark:text-amber-100">
                  Primero creá un proveedor en la sección Proveedores.
                </p>
              )}
            </div>
          </details>

          <section role="tabpanel" aria-label="Lista de precios" data-testid="reseller-price-list" className={displayMode === 'page' && pageTab !== 'prices' ? 'hidden' : 'space-y-4'}>
          {displayMode === 'page' ? (
            <div data-testid="reseller-price-bulk-panel" className="space-y-4 pb-28 sm:pb-20">
              <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                <div className="relative min-w-0 flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-muted)]" size={18} />
                  <input
                    type="search"
                    aria-label="Buscar producto en la lista de precios"
                    value={search}
                    onChange={event => { setSearch(event.target.value); setPriceProductPage(0); setSelectedPriceProductIds(new Set()); }}
                    placeholder="Buscar producto o código"
                    className="min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] py-2 pl-10 pr-3 text-sm text-[var(--ink)] outline-none focus:ring-2 focus:ring-[var(--accent)]"
                  />
                </div>
                <div role="group" aria-label="Origen de los productos" className="flex max-w-full gap-1 overflow-x-auto rounded-lg bg-[var(--surface-2)] p-1">
                  {[['all', 'Todos'], ['stock', 'Mi stock'], ...supplierLists.map(supplierList => [supplierList.id, supplierNameByListId.get(supplierList.id) ?? 'Proveedor'] as [string, string])].map(([filter, label]) => (
                    <button key={filter} type="button" aria-pressed={productListSourceFilter === filter}
                      onClick={() => { setProductListSourceFilter(filter); setPriceProductPage(0); setSelectedPriceProductIds(new Set()); }}
                      className={cn('min-h-8 shrink-0 rounded-md px-3 text-xs font-semibold', productListSourceFilter === filter ? 'bg-[var(--surface-1)] text-[var(--ink)] shadow-sm' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]')}>
                      {label}
                    </button>
                  ))}
                </div>
                <details className="relative ml-auto sm:hidden">
                  <summary aria-label="Más opciones de la lista de precios" className="flex min-h-10 min-w-10 cursor-pointer list-none items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-xl font-semibold text-[var(--ink)] [&::-webkit-details-marker]:hidden">⋯</summary>
                  <div className="absolute right-0 top-full z-30 mt-1 min-w-52 rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-1 shadow-xl">
                    <button type="button" onClick={() => onCreateProduct()} disabled={!canWrite} className="block min-h-10 w-full rounded-lg px-3 text-left text-sm font-semibold text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-50">Crear producto por pedido</button>
                    <button type="button" onClick={() => setPdfExportOpen(true)} disabled={items.length === 0} className="block min-h-10 w-full rounded-lg px-3 text-left text-sm font-semibold text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-50">Exportar PDF</button>
                  </div>
                </details>
                <button type="button" onClick={() => setPdfExportOpen(true)} disabled={items.length === 0} className="hidden min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold text-[var(--ink)] disabled:opacity-50 sm:inline-flex"><Download size={17} /> Exportar</button>
                <button type="button" onClick={() => onCreateProduct()} disabled={!canWrite}
                  className="hidden min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50 sm:inline-flex">
                  <PackagePlus size={17} /> Crear producto por pedido
                </button>
              </div>

              <div className="flex flex-col gap-2 xl:flex-row xl:items-center">
                <label className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-xs font-semibold text-[var(--ink-muted)]">
                  <span className="shrink-0">Categoría</span>
                  <select aria-label="Filtrar por categoría" value={categoryFilter} onChange={event => { setCategoryFilter(event.target.value); setPriceProductPage(0); }} className="min-w-0 flex-1 bg-transparent text-sm text-[var(--ink)] outline-none">
                    <option value="all">Todas las categorías</option>
                    {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
                    <option value="uncategorized">Sin categoría</option>
                  </select>
                </label>
                <button type="button" aria-expanded={advancedFiltersOpen} onClick={() => setAdvancedFiltersOpen(value => !value)} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">{advancedFiltersOpen ? 'Ocultar más filtros' : 'Más filtros'}</button>
              </div>
              {advancedFiltersOpen && <div className="grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 sm:grid-cols-2 xl:grid-cols-4">
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Precio revendedor desde<input type="number" min="0" value={priceMinFilter} onChange={event => { setPriceMinFilter(event.target.value); setPriceProductPage(0); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Precio revendedor hasta<input type="number" min="0" value={priceMaxFilter} onChange={event => { setPriceMaxFilter(event.target.value); setPriceProductPage(0); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Ganancia por unidad desde<input type="number" min="0" value={profitMinFilter} onChange={event => { setProfitMinFilter(event.target.value); setPriceProductPage(0); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Ganancia por unidad hasta<input type="number" min="0" value={profitMaxFilter} onChange={event => { setProfitMaxFilter(event.target.value); setPriceProductPage(0); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Margen desde %<input type="number" min="0" value={marginMinFilter} onChange={event => { setMarginMinFilter(event.target.value); setPriceProductPage(0); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Margen hasta %<input type="number" min="0" value={marginMaxFilter} onChange={event => { setMarginMaxFilter(event.target.value); setPriceProductPage(0); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Disponibilidad<select value={availabilityFilter} onChange={event => { setAvailabilityFilter(event.target.value as typeof availabilityFilter); setPriceProductPage(0); }} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]"><option value="all">Cualquiera</option><option value="in_stock">Con stock</option><option value="on_order">Por pedido</option><option value="out_of_stock">Agotado</option></select></label>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex min-h-10 items-center gap-2 text-xs font-semibold"><input type="checkbox" checked={withoutPhotoFilter} onChange={event => setWithoutPhotoFilter(event.target.checked)} className="size-4 accent-[var(--accent)]" />Sin foto</label>
                  <label className="flex min-h-10 items-center gap-2 text-xs font-semibold"><input type="checkbox" checked={uncategorizedFilter} onChange={event => setUncategorizedFilter(event.target.checked)} className="size-4 accent-[var(--accent)]" />Sin categoría</label>
                  <button type="button" onClick={() => { setCategoryFilter('all'); setPriceMinFilter(''); setPriceMaxFilter(''); setProfitMinFilter(''); setProfitMaxFilter(''); setMarginMinFilter(''); setMarginMaxFilter(''); setAvailabilityFilter('all'); setWithoutPhotoFilter(false); setUncategorizedFilter(false); setPriceListInclusionFilter('all'); setProductListSourceFilter('all'); setAdvisorFilter('all'); setMarginFilter('all'); setSearch(''); setPriceProductPage(0); }} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold">Limpiar filtros</button>
                </div>
              </div>}
              {pdfExportOpen && <section id="reseller-pdf-export-options" aria-label="Opciones de exportación" className="grid gap-3 rounded-xl border border-[var(--accent)] bg-[var(--surface-1)] p-4 md:grid-cols-[1.2fr_1fr_auto] md:items-end">
                <label className="text-xs font-semibold text-[var(--ink-muted)]">Qué productos incluir<select value={pdfExportScope} onChange={event => setPdfExportScope(event.target.value as typeof pdfExportScope)} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 text-sm text-[var(--ink)]">
                  <option value="full">Lista completa · {items.length} productos</option>
                  <option value="filtered">Resultados filtrados · {exportableFilteredCount} en la lista</option>
                  <option value="selected">Solo seleccionados · {exportableSelectedCount}</option>
                </select></label>
                <fieldset className="flex flex-wrap gap-2">
                  <legend className="mb-1 text-xs font-semibold text-[var(--ink-muted)]">Formato</legend>
                  {([['compact', 'Lista compacta'], ['photos', 'Catálogo con fotos']] as const).map(([format, label]) => <button key={format} type="button" aria-pressed={pdfExportFormat === format} onClick={() => setPdfExportFormat(format)} className={cn('min-h-9 rounded-lg border px-3 text-xs font-semibold', pdfExportFormat === format ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'border-[var(--line)] text-[var(--ink-muted)]')}>{label}</button>)}
                  <label className="flex min-h-9 items-center gap-2 px-2 text-xs font-semibold"><input type="checkbox" checked={pdfExportGrouped} onChange={event => setPdfExportGrouped(event.target.checked)} className="size-4 accent-[var(--accent)]" />Agrupar por categoría</label>
                </fieldset>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setPdfExportOpen(false)} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">Cerrar</button>
                  <button type="button" onClick={() => void handlePdf('preview')} disabled={generating || pdfExportProductCount === 0} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)] disabled:opacity-50">{generating ? 'Preparando…' : 'Ver PDF'}</button>
                  <button type="button" onClick={() => void handlePdf('download')} disabled={generating || pdfExportProductCount === 0} className="min-h-10 rounded-lg bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">{generating ? 'Preparando…' : 'Descargar'}</button>
                </div>
              </section>}
              {categories.length > 0 && supplierCategoryReviewGroups.length > 0 && <section className="flex flex-col gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[var(--ink)]">Categorías de proveedores</p>
                  <p className="text-xs text-[var(--ink-muted)]">Revisá una propuesta para {supplierCategoryReviewGroups.reduce((count, group) => count + group.productCount, 0).toLocaleString('es-AR')} productos importados. No se cambia nada hasta confirmar.</p>
                </div>
                <button type="button" onClick={openSupplierCategoryOrganization} disabled={!canWrite || supplierCategoryOrganizationBusy} className="min-h-10 shrink-0 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm font-semibold text-[var(--ink)] disabled:opacity-50">Ordenar en mis categorías</button>
              </section>}

              {productListSourceFilter === 'stock' && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3">
                  <span className="mr-auto text-sm font-semibold text-[var(--ink)]">Mi stock: {sourceStockProducts.length} productos filtrados</span>
                  <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || stockShortcutRemoveIds.length === 0}
                    onClick={() => requestBulkConfirmation('remove', sourceStockProducts.map(product => product.id))}
                    className="min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-45">
                    Quitar los {stockShortcutRemoveIds.length} de Mi stock de la lista
                  </button>
                  <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || stockShortcutAddIds.length === 0}
                    onClick={() => requestBulkConfirmation('add', sourceStockProducts.map(product => product.id))}
                    className="min-h-9 rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-ink)] disabled:opacity-45">
                    Agregar los {stockShortcutAddIds.length} que faltan
                  </button>
                </div>
              )}

              <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por estado">
                <button type="button" aria-pressed={priceListInclusionFilter === 'all' && advisorFilter === 'all' && marginFilter === 'all'}
                  onClick={() => { setPriceListInclusionFilter('all'); setAdvisorFilter('all'); setMarginFilter('all'); setPriceProductPage(0); }}
                  className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', priceListInclusionFilter === 'all' && advisorFilter === 'all' && marginFilter === 'all' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  Todos · {visibleProducts.length}
                </button>
                <button type="button" aria-pressed={priceListInclusionFilter === 'included' && advisorFilter === 'all' && marginFilter === 'all'}
                  onClick={() => { setPriceListInclusionFilter('included'); setAdvisorFilter('all'); setMarginFilter('all'); setPriceProductPage(0); }}
                  className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', priceListInclusionFilter === 'included' && advisorFilter === 'all' && marginFilter === 'all' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  En la lista · {items.length}
                </button>
                <button type="button" aria-pressed={priceListInclusionFilter === 'excluded'}
                  onClick={() => { setPriceListInclusionFilter('excluded'); setAdvisorFilter('all'); setMarginFilter('all'); setPriceProductPage(0); }}
                  className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', priceListInclusionFilter === 'excluded' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  Fuera de la lista · {visibleProducts.filter(product => !itemByProductId.has(product.id)).length}
                </button>
                <button type="button" aria-pressed={marginFilter === 'low'} onClick={() => { setPriceListInclusionFilter('all'); setAdvisorFilter('all'); setMarginFilter('low'); setPriceProductPage(0); }} className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', marginFilter === 'low' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  Ganancia baja · {lowMarginProductCount}
                </button>
                <button type="button" aria-pressed={advisorFilter === 'balanced'} onClick={() => { setPriceListInclusionFilter('all'); setAdvisorFilter('balanced'); setMarginFilter('all'); setPriceProductPage(0); }} className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', advisorFilter === 'balanced' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  {adviceSummary.balanced} saludables
                </button>
                <button type="button" aria-pressed={advisorFilter === 'review'} onClick={() => { setPriceListInclusionFilter('all'); setAdvisorFilter('review'); setMarginFilter('all'); setPriceProductPage(0); }} className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', advisorFilter === 'review' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  {adviceSummary.review} para revisar
                </button>
                <button type="button" aria-pressed={advisorFilter === 'critical'} onClick={() => { setPriceListInclusionFilter('all'); setAdvisorFilter('critical'); setMarginFilter('all'); setPriceProductPage(0); }} className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', advisorFilter === 'critical' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  {adviceSummary.critical} con pérdida
                </button>
                {adviceSummary.missing > 0 && <button type="button" aria-pressed={advisorFilter === 'missing'} onClick={() => { setPriceListInclusionFilter('all'); setAdvisorFilter('missing'); setMarginFilter('all'); setPriceProductPage(0); }} className={cn('min-h-8 rounded-full px-3 text-xs font-semibold', advisorFilter === 'missing' ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>
                  {adviceSummary.missing} sin costo
                </button>}
              </div>

              <div className="hidden overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface-1)] sm:block">
                <table className="w-full min-w-[900px] border-collapse text-sm" aria-label="Productos de la lista de precios">
                  <thead className="bg-[var(--surface-2)] text-left text-xs text-[var(--ink-muted)]">
                    <tr className="border-b border-[var(--line)]">
                      <th scope="col" className="w-12 px-3 py-3">
                        <input ref={pricePageSelectAllRef} type="checkbox" aria-label="Elegir todos los que se ven" checked={allPricePageSelected} onChange={toggleVisiblePriceSelection} disabled={!canWrite || visiblePricePageProducts.length === 0} className="size-4 accent-[var(--accent)]" />
                      </th>
                      <th scope="col" className="px-3 py-3">Producto</th>
                      <th scope="col" className="px-3 py-3 text-right">Costo</th>
                      <th scope="col" className="px-3 py-3 text-right">Minorista</th>
                      <th scope="col" className="px-3 py-3 text-right">Revendedor</th>
                      <th scope="col" className="px-3 py-3 text-right">Ganás</th>
                      <th scope="col" className="px-3 py-3">Estado</th>
                      <th scope="col" className="w-24 px-3 py-3 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePricePageProducts.map(product => {
                      const item = itemByProductId.get(product.id);
                      const economics = getResellerProductEconomics(product, holdings, holdingsEnabled);
                      const pricingItem = item ?? { pricingMode: 'default' as const, discountPercent: null, fixedPrice: null };
                      const resellerPrice = resolvePriceListPrice(product.salePrice, discount, pricingItem);
                      const profit = economics.purchaseCost === null ? null : resellerPrice - economics.purchaseCost;
                      const advice = pricingAdviceByProductId.get(product.id);
                      const marginSuggestion = marginSuggestionsByProductId.get(product.id);
                      const sourceList = supplierListByProductId.get(product.id);
                      const statusLabel = advice?.status === 'balanced' ? 'Saludable'
                        : advice?.status === 'loss' ? 'Con pérdida'
                          : advice?.status === 'missing_cost' ? 'Sin costo'
                            : advice?.status === 'low_margin' || advice?.status === 'not_competitive' ? 'Para revisar' : '—';
                      const expanded = editingPriceProductId === product.id;
                      return <React.Fragment key={product.id}>
                        <tr className="border-b border-[var(--line)] align-middle hover:bg-[var(--surface-2)]/60">
                          <td className="px-3 py-3"><input type="checkbox" aria-label={`Elegir ${product.name}`} checked={selectedPriceProductIds.has(product.id)} onChange={() => setSelectedPriceProductIds(current => { const next = new Set(current); if (next.has(product.id)) next.delete(product.id); else next.add(product.id); return next; })} disabled={!canWrite || bulkBusy} className="size-4 accent-[var(--accent)]" /></td>
                          <td className="px-3 py-3">
                            <div className="flex min-w-0 items-center gap-3">
                              <ProductThumbnail product={product} sizeClassName="size-10" />
                              <div className="min-w-0"><p className="max-w-[22rem] truncate font-semibold text-[var(--ink)]">{product.name}</p><p className="text-xs text-[var(--ink-muted)]">{sourceList ? `${supplierNameByListId.get(sourceList.id) ?? 'Proveedor'} · ` : 'Mi stock · '}{product.category || 'Sin categoría'} · {product.stock} en stock</p></div>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-right text-[var(--ink-muted)]">{economics.purchaseCost === null ? '—' : formatCurrency(economics.purchaseCost)}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-right text-[var(--ink-muted)]">{formatCurrency(product.salePrice)}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-right font-semibold text-[var(--ink)]">{formatCurrency(resellerPrice)}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-right text-[var(--ink)]">{profit === null ? '—' : formatCurrency(profit)}</td>
                          <td className="px-3 py-3"><div className="space-y-1"><span className={cn('inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold', item ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'bg-[var(--surface-2)] text-[var(--ink-muted)]')}>{item ? 'En la lista' : 'Fuera de la lista'}</span><p className="text-xs text-[var(--ink-muted)]">{item?.availability === 'on_order' ? 'Por pedido' : item ? 'Disponible' : statusLabel}</p>{advice && advice.status !== 'balanced' && <p title={advice.message} className="max-w-52 text-[11px] leading-snug text-[var(--ink-muted)]">{advice.message}</p>}{item && marginSuggestion?.low && <p className="max-w-52 text-xs text-[var(--ink-muted)]">Sugerido: {formatCurrency(marginSuggestion.suggestedResellerPrice)} (ganás {formatCurrency(marginSuggestion.suggestedResellerPrice - marginSuggestion.cost)})</p>}</div></td>
                          <td className="space-y-1 px-3 py-3 text-right"><button type="button" onClick={() => onEditCatalogProduct(product)} disabled={!canWrite || bulkBusy} className="min-h-8 rounded-lg border border-[var(--line)] px-2 text-[11px] font-semibold text-[var(--ink)] disabled:opacity-45">Editar ficha</button>{item ? <button type="button" onClick={() => setEditingPriceProductId(expanded ? null : product.id)} disabled={!canWrite || bulkBusy} aria-expanded={expanded} className="block min-h-8 w-full rounded-lg border border-[var(--line)] px-2 text-[11px] font-semibold text-[var(--ink)] disabled:opacity-45">{expanded ? 'Cerrar precio' : 'Editar precio'}</button> : <button type="button" onClick={() => toggleProduct(product)} disabled={!canWrite || bulkBusy} className="block min-h-8 w-full rounded-lg bg-[var(--primary)] px-2 text-[11px] font-semibold text-[var(--primary-ink)] disabled:opacity-50">Agregar a la lista</button>}{item && marginSuggestion?.low && <button type="button" onClick={() => requestMarginPriceApply([product.id])} disabled={!canWrite || bulkBusy || itemsDirty || marginRulesSaveStatus !== 'saved'} className="block min-h-8 w-full rounded-lg bg-[var(--primary)] px-2 text-[11px] font-semibold text-[var(--primary-ink)] disabled:opacity-50">Aplicar</button>}</td>
                        </tr>
                        {expanded && item && <tr className="border-b border-[var(--line)] bg-[var(--surface-2)]/60"><td colSpan={8} className="px-4 py-4">
                          <div className="grid gap-3 sm:grid-cols-3">
                            <label className="text-xs font-semibold text-[var(--ink-muted)]">Regla de precio<select aria-label={`Regla de precio para ${product.name}`} value={item.pricingMode} disabled={!canWrite || bulkBusy} onChange={event => updateItem(product.id, { pricingMode: event.target.value as PriceListPricingMode, discountPercent: event.target.value === 'discount' ? discount : null, fixedPrice: event.target.value === 'fixed' ? resellerPrice : null })} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]"><option value="default">Descuento general</option><option value="discount">Otro descuento</option><option value="fixed">Precio fijo</option></select></label>
                            {item.pricingMode === 'discount' && <label className="text-xs font-semibold text-[var(--ink-muted)]">Descuento<input aria-label={`Descuento para ${product.name}`} type="number" min="0" max="100" step="0.5" value={item.discountPercent ?? 0} disabled={!canWrite || bulkBusy} onChange={event => updateItem(product.id, { discountPercent: Number(event.target.value) })} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>}
                            {item.pricingMode === 'fixed' && <label className="text-xs font-semibold text-[var(--ink-muted)]">Precio fijo<MoneyInput aria-label={`Precio fijo para ${product.name}`} min="0" value={item.fixedPrice ?? 0} disabled={!canWrite || bulkBusy} onChange={event => updateItem(product.id, { fixedPrice: Number(event.target.value) })} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>}
                            <div className="text-xs font-semibold text-[var(--ink-muted)]">Precio para revendedores<p className="mt-1 text-base font-bold text-[var(--ink)]">{formatCurrency(resellerPrice)}</p></div>
                            <label className="text-xs font-semibold text-[var(--ink-muted)]">Disponibilidad<select aria-label={`Disponibilidad para ${product.name}`} value={item.availability} disabled={!canWrite || bulkBusy} onChange={event => updateItem(product.id, { availability: event.target.value as PriceListItem['availability'] })} className="mt-1 min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]"><option value="in_stock">Disponible</option><option value="on_order">Por pedido</option></select></label>
                          </div>
                          {advice && <p className="mt-3 text-sm text-[var(--ink-muted)]">{advice.message}</p>}
                        </td></tr>}
                      </React.Fragment>;
                    })}
                    {visiblePricePageProducts.length === 0 && <tr><td colSpan={8} className="px-4 py-12 text-center text-sm text-[var(--ink-muted)]">No encontramos productos con estos filtros.</td></tr>}
                  </tbody>
                </table>
              </div>

              <ul className="space-y-2 sm:hidden" aria-label="Productos de la lista de precios para celular" data-testid="reseller-price-list-mobile">
                {visiblePricePageProducts.map(product => {
                  const item = itemByProductId.get(product.id);
                  const economics = getResellerProductEconomics(product, holdings, holdingsEnabled);
                  const resellerPrice = resolvePriceListPrice(product.salePrice, discount, item ?? { pricingMode: 'default', discountPercent: null, fixedPrice: null });
                  const profit = economics.purchaseCost === null ? null : resellerPrice - economics.purchaseCost;
                  const marginSuggestion = marginSuggestionsByProductId.get(product.id);
                  const sourceList = supplierListByProductId.get(product.id);
                  return <li key={product.id}>
                    <article className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <input type="checkbox" aria-label={`Elegir ${product.name}`} checked={selectedPriceProductIds.has(product.id)} onChange={() => setSelectedPriceProductIds(current => { const next = new Set(current); if (next.has(product.id)) next.delete(product.id); else next.add(product.id); return next; })} disabled={!canWrite || bulkBusy} className="size-4 shrink-0 accent-[var(--accent)]" />
                        <button type="button" onClick={() => setEditingPriceProductId(product.id)} aria-label={`Editar precio de ${product.name}`} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                          <ProductThumbnail product={product} sizeClassName="size-[52px]" />
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 block text-sm font-semibold text-[var(--ink)]">{product.name}</span>
                            <span className="mt-1 block truncate text-xs text-[var(--ink-muted)]">{sourceList ? `${supplierNameByListId.get(sourceList.id) ?? 'Proveedor'} · ` : 'Mi stock · '}{product.category || 'Sin categoría'}</span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block text-[10px] text-[var(--ink-muted)]">Revendedor</span>
                            <span className="block text-sm font-bold tabular-nums text-[var(--ink)]">{formatCurrency(resellerPrice)}</span>
                            <span className="mt-1 block text-[10px] leading-tight text-[var(--ink-muted)]">ganás {profit === null ? '—' : formatCurrency(profit)}</span>
                          </span>
                        </button>
                      </div>
                      <p className="mt-2 flex items-center gap-1.5 pl-7 text-xs font-medium text-[var(--ink-muted)]">
                        <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', item ? 'bg-[var(--accent)]' : 'bg-[var(--line-strong)]')} />
                        <span className="whitespace-nowrap">{item ? 'En la lista' : 'Fuera'}</span>
                        {item && <span className="truncate">· {item.availability === 'on_order' ? 'Por pedido' : 'Disponible'}</span>}
                      </p>
                      <div className="mt-3 grid grid-cols-2 gap-2 pl-7">
                        <button type="button" onClick={() => onEditCatalogProduct(product)} disabled={!canWrite || bulkBusy} className="min-h-9 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold text-[var(--ink)] disabled:opacity-45">Editar ficha</button>
                        {item
                          ? <button type="button" onClick={() => setEditingPriceProductId(product.id)} disabled={!canWrite || bulkBusy} className="min-h-9 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold text-[var(--ink)] disabled:opacity-45">Editar precio</button>
                          : <button type="button" onClick={() => toggleProduct(product)} disabled={!canWrite || bulkBusy} className="min-h-9 rounded-lg bg-[var(--primary)] px-2 text-xs font-semibold text-[var(--primary-ink)] disabled:opacity-50">Agregar a la lista</button>}
                      </div>
                      {item && marginSuggestion?.low && <div className="mt-2 flex items-center justify-between gap-2 pl-7">
                        <p className="min-w-0 text-xs text-[var(--ink-muted)]">Sugerido: {formatCurrency(marginSuggestion.suggestedResellerPrice)} · ganás {formatCurrency(marginSuggestion.suggestedResellerPrice - marginSuggestion.cost)}</p>
                        <button type="button" onClick={() => requestMarginPriceApply([product.id])} disabled={!canWrite || bulkBusy || itemsDirty || marginRulesSaveStatus !== 'saved'} className="min-h-8 shrink-0 rounded-lg bg-[var(--primary)] px-2.5 text-xs font-semibold text-[var(--primary-ink)] disabled:opacity-50">Aplicar</button>
                      </div>}
                    </article>
                  </li>;
                })}
                {visiblePricePageProducts.length === 0 && <li className="rounded-xl border border-dashed border-[var(--line)] px-4 py-10 text-center text-sm text-[var(--ink-muted)]">No encontramos productos con estos filtros.</li>}
              </ul>

              <div className="flex flex-col gap-3 text-sm text-[var(--ink-muted)] sm:flex-row sm:items-center sm:justify-between">
                <p>Mostrando {resellerVisibleProducts.length === 0 ? 0 : priceProductPage * PRICE_LIST_PAGE_SIZE + 1}–{Math.min((priceProductPage + 1) * PRICE_LIST_PAGE_SIZE, resellerVisibleProducts.length)} de {resellerVisibleProducts.length} productos · {items.length} en la lista</p>
                <div className="flex items-center gap-2"><button type="button" aria-label="Página anterior" onClick={() => setPriceProductPage(page => Math.max(0, page - 1))} disabled={priceProductPage === 0} className="min-h-9 rounded-lg border border-[var(--line)] px-3 disabled:opacity-40">Anterior</button><span aria-live="polite">{priceProductPage + 1} / {priceProductPageCount}</span><button type="button" aria-label="Página siguiente" onClick={() => setPriceProductPage(page => Math.min(priceProductPageCount - 1, page + 1))} disabled={priceProductPage >= priceProductPageCount - 1} className="min-h-9 rounded-lg border border-[var(--line)] px-3 disabled:opacity-40">Siguiente</button></div>
              </div>

              <footer className="hidden flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4 sm:flex">
                <p className="text-xs text-[var(--ink-muted)]">La inclusión y la disponibilidad se guardan automáticamente. Los cambios de precio se guardan al confirmar «Guardar lista».</p>
                <div className="flex gap-2"><button type="button" onClick={() => void handlePdf('preview')} disabled={generating || items.length === 0} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">Ver PDF</button><button type="button" onClick={() => void handlePdf('download')} disabled={generating || items.length === 0} className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">Descargar</button><button type="button" onClick={handleSave} disabled={!canWrite || saving || bulkBusy} className="min-h-10 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">Guardar lista</button></div>
              </footer>
            </div>
          ) : (
            <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar productos..."
                className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3 outline-none focus:ring-2 focus:ring-[#365fad] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <button
              type="button"
              onClick={() => onCreateProduct()}
              disabled={!canWrite}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 font-semibold text-white transition-colors hover:bg-slate-700 disabled:opacity-50 dark:bg-white dark:text-slate-900"
            >
              <PackagePlus size={18} />
              Crear producto por pedido
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            {resellerVisibleProducts.map((product) => {
              const item = itemByProductId.get(product.id);
              const resolvedPrice = item
                ? resolvePriceListPrice(product.salePrice, discount, item)
                : null;
              const economics = getResellerProductEconomics(product, holdings, holdingsEnabled);
              const unitProfit = resolvedPrice === null || economics.purchaseCost === null
                ? null
                : resolvedPrice - economics.purchaseCost;
              const profitMargin = resolvedPrice && unitProfit !== null
                ? (unitProfit / resolvedPrice) * 100
                : null;
              const pricingAdvice = pricingAdviceByProductId.get(product.id);
              return (
                <article
                  key={product.id}
                  className={cn(
                    'rounded-xl border p-3 transition-colors sm:rounded-2xl sm:p-4',
                    item
                      ? 'border-indigo-200 bg-white dark:border-indigo-800 dark:bg-slate-900'
                      : 'border-slate-200 bg-slate-50/70 opacity-75 dark:border-slate-800 dark:bg-slate-900/40',
                  )}
                >
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-[minmax(12rem,1fr)_11rem_11rem_10rem] lg:items-end lg:gap-4">
                    <div className="col-span-2 flex items-start gap-3 lg:col-span-1">
                      <input
                        type="checkbox"
                        checked={Boolean(item)}
                        disabled={!canWrite}
                        onChange={() => toggleProduct(product)}
                        aria-label={`Incluir ${product.name}`}
                        className="mt-1 h-5 w-5 rounded border-slate-300 text-[#365fad] focus:ring-[#365fad]"
                      />
                      <div className="min-w-0">
                        <p className="truncate font-bold text-slate-900 dark:text-white">{product.name}</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Minorista: {formatCurrency(product.salePrice)} · Costo: {economics.purchaseCost === null ? 'sin cargar' : formatCurrency(economics.purchaseCost)} · Stock: {product.stock}
                        </p>
                        {product.catalogOnly && (
                          <>
                            <p className="mt-1 inline-flex rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">
                              Solo catálogo · no está en stock
                            </p>
                            <div className="mt-2 flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => onEditCatalogProduct(product)}
                                disabled={!canWrite}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                              >
                                <Pencil size={12} /> Editar ficha
                              </button>
                              <button
                                type="button"
                                onClick={() => onPromoteToStock(product)}
                                disabled={!canWrite}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                <PackageCheck size={12} /> Agregar al stock
                              </button>
                            </div>
                          </>
                        )}
                        {item?.supplierListId && (
                          <p className="mt-1 text-xs font-bold text-amber-700 dark:text-amber-300">
                            Lista: {supplierNameByListId.get(item.supplierListId) ?? 'Proveedor'}
                          </p>
                        )}
                      </div>
                    </div>

                    <label className="col-span-2 block lg:col-span-1">
                      <span className="mb-1 block text-xs font-semibold text-slate-500">Regla de precio</span>
                      <select
                        value={item?.pricingMode ?? 'default'}
                        disabled={!item || !canWrite}
                        onChange={(event) => updateItem(product.id, {
                          pricingMode: event.target.value as PriceListPricingMode,
                          discountPercent: event.target.value === 'discount' ? discount : null,
                          fixedPrice: event.target.value === 'fixed' ? resolvedPrice : null,
                        })}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      >
                        <option value="default">Descuento general</option>
                        <option value="discount">Otro descuento</option>
                        <option value="fixed">Precio fijo</option>
                      </select>
                    </label>

                    <label className="block min-w-0">
                      <span className="mb-1 block text-xs font-semibold text-slate-500">
                        {item?.pricingMode === 'fixed' ? 'Precio' : item?.pricingMode === 'discount' ? 'Descuento' : 'Precio calculado'}
                      </span>
                      {item?.pricingMode === 'fixed' ? (
                        <MoneyInput
                          min="0"
                          value={item.fixedPrice ?? 0}
                          disabled={!canWrite}
                          onChange={(event) => updateItem(product.id, { fixedPrice: Number(event.target.value) })}
                          className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-3 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        />
                      ) : item?.pricingMode === 'discount' ? (
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.5"
                            value={item.discountPercent ?? 0}
                            disabled={!canWrite}
                            onChange={(event) => updateItem(product.id, { discountPercent: Number(event.target.value) })}
                            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 pr-8 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500">%</span>
                        </div>
                      ) : (
                        <div className="rounded-xl bg-emerald-50 px-3 py-2 font-bold text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
                          {item ? formatCurrency(resolvedPrice ?? 0) : '—'}
                        </div>
                      )}
                    </label>

                    <label className="block min-w-0">
                      <span className="mb-1 block text-xs font-semibold text-slate-500">Disponibilidad</span>
                      <select
                        value={item?.availability ?? 'on_order'}
                        disabled={!item || !canWrite}
                        onChange={(event) => updateItem(product.id, {
                          availability: event.target.value as PriceListItem['availability'],
                        })}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      >
                        <option value="in_stock">Disponible</option>
                        <option value="on_order">Por pedido</option>
                      </select>
                    </label>
                  </div>
                  {item && item.pricingMode !== 'default' && (
                    <p className="mt-2 text-right text-sm font-bold text-emerald-700 dark:text-emerald-300">
                      Precio revendedor: {formatCurrency(resolvedPrice ?? 0)}
                    </p>
                  )}
                  {item && (
                    <div className="mt-1 text-right text-xs font-semibold text-slate-600 dark:text-slate-300">
                      {unitProfit === null ? (
                        <p className="font-bold text-rose-600 dark:text-rose-300">Ganancia no disponible: falta cargar el costo.</p>
                      ) : (
                        <>
                          <p>
                            {economics.costBasis === 'last_known'
                              ? 'Ganancia según último costo'
                              : economics.hasMixedPurchaseCosts
                                ? 'Ganancia mínima por unidad'
                                : 'Ganancia por unidad'}: {formatCurrency(unitProfit)}{profitMargin === null ? '' : ` (${profitMargin.toFixed(1)}%)`}
                          </p>
                          {economics.hasMixedPurchaseCosts && economics.purchaseCostRange && (
                            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              Cálculo conservador con el costo más alto. Costos cargados: {formatCurrency(economics.purchaseCostRange[0])} a {formatCurrency(economics.purchaseCostRange[1])}.
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {item && pricingAdvice && (
                    <div className={cn(
                      'mt-3 rounded-xl border p-3 text-sm',
                      pricingAdvice.status === 'balanced' && 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200',
                      pricingAdvice.status === 'loss' && 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200',
                      pricingAdvice.status === 'low_margin' && 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200',
                      pricingAdvice.status === 'not_competitive' && 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200',
                      pricingAdvice.status === 'missing_cost' && 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200',
                    )}>
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <p className="font-bold">
                            {pricingAdvice.status === 'balanced' && 'Precio saludable'}
                            {pricingAdvice.status === 'loss' && 'Alerta: venta con pérdida'}
                            {pricingAdvice.status === 'low_margin' && 'Margen demasiado bajo'}
                            {pricingAdvice.status === 'not_competitive' && 'Precio poco atractivo o sin margen suficiente'}
                            {pricingAdvice.status === 'missing_cost' && 'No se puede calcular todavía'}
                          </p>
                          <p className="mt-1 text-xs leading-relaxed opacity-90">{pricingAdvice.message}</p>
                          {pricingAdvice.currentOwnerMarginPercent !== null && pricingAdvice.currentResellerMarginPercent !== null && (
                            <p className="mt-2 text-xs font-semibold">
                              Tu margen: {pricingAdvice.currentOwnerMarginPercent.toFixed(1)}% · Descuento revendedor: {pricingAdvice.currentResellerMarginPercent.toFixed(1)}%
                              {pricingAdvice.maximumSafeDiscountPercent !== null && ` · Máximo seguro: ${pricingAdvice.maximumSafeDiscountPercent.toFixed(1)}%`}
                            </p>
                          )}
                          {pricingAdvice.suggestedPrice !== null && pricingAdvice.status !== 'balanced' && (
                            <p className="mt-1 text-xs font-bold">
                              Sugerencia: {pricingAdvice.suggestedDiscountPercent === null
                                ? `precio mínimo ${formatCurrency(pricingAdvice.suggestedPrice)}`
                                : `${pricingAdvice.suggestedDiscountPercent.toFixed(1)}% → ${formatCurrency(pricingAdvice.suggestedPrice)}`}
                            </p>
                          )}
                        </div>
                        {pricingAdvice.status !== 'balanced' && pricingAdvice.suggestedDiscountPercent !== null && (
                          <button
                            type="button"
                            disabled={!canWrite}
                            onClick={() => updateItem(product.id, {
                              pricingMode: 'discount',
                              discountPercent: pricingAdvice.suggestedDiscountPercent,
                              fixedPrice: null,
                            })}
                            className="shrink-0 rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-50 dark:bg-white dark:text-slate-900"
                          >
                            Aplicar {pricingAdvice.suggestedDiscountPercent.toFixed(1)}%
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
            {resellerVisibleProducts.length === 0 && (
              <div className="py-10 text-center text-sm text-slate-500">
                <p>{advisorFilter === 'all' ? 'No encontramos productos.' : 'No hay productos dentro de este grupo.'}</p>
                {advisorFilter !== 'all' && (
                  <button type="button" onClick={() => setAdvisorFilter('all')} className="mt-2 font-bold text-violet-700 hover:underline dark:text-violet-300">
                    Mostrar todos
                  </button>
                )}
              </div>
            )}
          </div>

          <footer className="flex shrink-0 flex-col gap-2 border-t border-slate-200 pt-3 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:pt-4">
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 sm:text-sm">
              {items.length} producto{items.length === 1 ? '' : 's'} incluido{items.length === 1 ? '' : 's'}
            </p>
            <div className="grid w-full grid-cols-3 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
              <button type="button" onClick={() => handlePdf('preview')} disabled={generating || items.length === 0} className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-2 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 sm:gap-2 sm:px-3 sm:text-base">
                {generating ? <Loader2 size={17} className="animate-spin" /> : <Eye size={17} />}
                Ver PDF
              </button>
              <button type="button" onClick={() => handlePdf('download')} disabled={generating || items.length === 0} className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-2 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 sm:gap-2 sm:px-3 sm:text-base">
                <Download size={17} />
                Descargar
              </button>
              <button type="button" onClick={handleSave} disabled={!canWrite || saving} className="inline-flex min-w-0 items-center justify-center gap-1.5 rounded-xl bg-[#365fad] px-2 py-2 text-xs font-semibold text-white disabled:opacity-50 sm:gap-2 sm:px-4 sm:text-base">
                {saving ? <Loader2 size={17} className="animate-spin" /> : <Save size={17} />}
                <span>Guardar<span className="hidden sm:inline"> lista</span></span>
              </button>
            </div>
          </footer>
            </>
          )}
          </section>
        </div>
      ) : null}
    </Modal>

    <ResellerPortal>
    <Modal
      isOpen={supplierExtensionHelpOpen}
      onClose={() => setSupplierExtensionHelpOpen(false)}
      title="Importar desde Chrome"
      className="w-[calc(100%_-_1rem)] max-w-2xl"
    >
      <div className="space-y-5 text-[var(--ink)]">
        <p className="text-sm text-[var(--ink-muted)]"><span className="hidden sm:inline">La tienda carga los productos dentro de Chrome. La extensión lee solo lo que ves en esa pestaña y no comparte cookies ni datos de sesión.</span><span className="sm:hidden">Hacelo desde una PC con Chrome. La extensión lee lo que muestra la tienda y no comparte cookies ni datos de sesión.</span></p>
        <ol className="grid gap-4 sm:grid-cols-3">
          {[
            ['1. Abrí la tienda', 'En Chrome, entrá a la lista del proveedor y abrí RivaStock desde el ícono de extensiones.', '/images/i37-extension-step-1.png'],
            ['2. Leé los productos', 'Elegí «Importar productos de esta página». La extensión recorre productos y páginas seguras.', '/images/i37-extension-step-2.png'],
            ['3. Revisá la captura', 'Tocá «Terminar y llevar a RivaStock». Revisá precios, moneda y fotos antes de agregar.', '/images/i37-extension-step-3.png'],
          ].map(([title, copy, image]) => <li key={title} className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface-1)]">
            <img src={image} alt={`Captura del paso ${title}`} loading="lazy" className="aspect-[4/3] w-full border-b border-[var(--line)] object-cover object-top" />
            <div className="space-y-1 p-3"><h4 className="text-sm font-bold">{title}</h4><p className="text-xs leading-relaxed text-[var(--ink-muted)]">{copy}</p></div>
          </li>)}
        </ol>
        <a href="/downloads/rivastock-facebook.zip" download="rivastock-facebook.zip" className="inline-flex min-h-11 items-center rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)]">Instalar o actualizar la extensión</a>
      </div>
    </Modal>

    <Modal
      isOpen={accessCodeDialogOpen}
      onClose={() => {
        if (savingAccessCode) return;
        setAccessCodeDialogOpen(false);
        setNewAccessCode('');
        setRepeatedAccessCode('');
        setShowAccessCode(false);
      }}
      title="Cambiar código"
      className="w-[calc(100%_-_1rem)] max-w-lg"
    >
      <div className="space-y-4 text-[var(--ink)]">
        <p className="text-sm text-[var(--ink-muted)]">Elegí el código que vas a compartir con tus revendedores. Tiene que tener al menos 6 caracteres.</p>
        <label className="block text-sm font-semibold">Nuevo código
          <input type={showAccessCode ? 'text' : 'password'} name="reseller-code-new" autoComplete="off" value={newAccessCode} onChange={event => setNewAccessCode(event.target.value)} disabled={savingAccessCode} className="mt-1.5 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 text-[var(--ink)]" />
        </label>
        <label className="block text-sm font-semibold">Repetir código
          <input type={showAccessCode ? 'text' : 'password'} name="reseller-code-repeat" autoComplete="off" value={repeatedAccessCode} onChange={event => setRepeatedAccessCode(event.target.value)} disabled={savingAccessCode} className="mt-1.5 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 text-[var(--ink)]" />
        </label>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <button type="button" onClick={() => setShowAccessCode(value => !value)} disabled={savingAccessCode} className="min-h-10 self-start rounded-lg px-2 text-sm font-semibold text-[var(--ink-muted)] disabled:opacity-50">{showAccessCode ? 'Ocultar códigos' : 'Mostrar códigos'}</button>
          <div className="flex gap-2"><button type="button" onClick={() => { setAccessCodeDialogOpen(false); setNewAccessCode(''); setRepeatedAccessCode(''); setShowAccessCode(false); }} disabled={savingAccessCode} className="min-h-10 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold text-[var(--ink)] disabled:opacity-50">Cancelar</button><button type="button" onClick={() => void handleSaveAccessCode()} disabled={!canWrite || savingAccessCode || newAccessCode.trim().length < 6 || newAccessCode.trim().toLocaleLowerCase('es-AR') !== repeatedAccessCode.trim().toLocaleLowerCase('es-AR')} className="min-h-10 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">{savingAccessCode ? 'Guardando…' : 'Guardar'}</button></div>
        </div>
      </div>
    </Modal>

    <Modal
      isOpen={supplierImportConfirmation !== null}
      onClose={() => setSupplierImportConfirmation(null)}
      title="Confirmar productos"
      className="w-[calc(100%_-_1rem)] max-w-lg"
    >
      {supplierImportConfirmation && <div className="space-y-4">
        <p className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 text-sm leading-relaxed text-[var(--ink)]">{supplierImportConfirmation.count > 0 ? <>Vas a agregar <strong>{supplierImportConfirmation.count.toLocaleString('es-AR')} producto{supplierImportConfirmation.count === 1 ? '' : 's'}</strong>{supplierImportConfirmation.withPhoto ? ' con foto' : ''}{supplierImportConfirmation.filterText ? ` de «${supplierImportConfirmation.filterText}»` : ''} a la lista del proveedor.</> : 'No hay productos con precio para agregar.'}{supplierImportConfirmation.noPriceCount > 0 && <span className="mt-2 block">También se quitarán {supplierImportConfirmation.noPriceCount} productos sin precio de la lista. Se conservan en Stock.</span>}</p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={() => setSupplierImportConfirmation(null)} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold text-[var(--ink)]">Cancelar</button><button type="button" onClick={() => void handleAddSupplierImportBatch(true)} className="min-h-11 rounded-xl bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)]">{supplierImportConfirmation.count > 0 ? 'Actualizar lista' : 'Quitar productos sin precio'}</button></div>
      </div>}
    </Modal>

    {displayMode === 'page' && pageTab === 'prices' && editingPriceProduct && (
      <div data-testid="reseller-price-editor-backdrop" className="fixed inset-0 z-[110] flex items-end bg-black/45 sm:hidden" role="presentation" onClick={() => setEditingPriceProductId(null)}>
        <section ref={editingPriceSheetRef} tabIndex={-1} data-testid="reseller-price-editor" role="dialog" aria-modal="true" aria-label={`Editar ${editingPriceProduct.name}`} onClick={event => event.stopPropagation()} className="max-h-[88dvh] w-full overflow-y-auto overscroll-contain rounded-t-2xl border border-[var(--line)] bg-[var(--surface-1)] pb-[calc(env(safe-area-inset-bottom)+1rem)] text-[var(--ink)] shadow-2xl">
          <header className="sticky top-0 flex items-start justify-between gap-3 border-b border-[var(--line)] bg-[var(--surface-1)] p-4">
            <div className="min-w-0"><h2 className="line-clamp-2 font-semibold">{editingPriceProduct.name}</h2><p className="mt-1 text-xs text-[var(--ink-muted)]">{editingPriceEconomics?.purchaseCost === null || editingPriceEconomics?.purchaseCost === undefined ? 'Sin costo registrado' : `Costo ${formatCurrency(editingPriceEconomics.purchaseCost)}`}</p></div>
            <button type="button" aria-label="Cerrar edición" onClick={() => setEditingPriceProductId(null)} className="min-h-10 min-w-10 rounded-lg border border-[var(--line)] text-lg">×</button>
          </header>
          {editingPriceItem ? <div className="space-y-4 p-4">
            <div className="grid gap-3">
              <label className="text-xs font-semibold text-[var(--ink-muted)]">Regla de precio<select aria-label={`Regla de precio para ${editingPriceProduct.name}`} value={editingPriceItem.pricingMode} disabled={!canWrite || bulkBusy} onChange={event => updateItem(editingPriceProduct.id, { pricingMode: event.target.value as PriceListPricingMode, discountPercent: event.target.value === 'discount' ? discount : null, fixedPrice: event.target.value === 'fixed' ? editingResellerPrice : null })} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]"><option value="default">Descuento general</option><option value="discount">Otro descuento</option><option value="fixed">Precio fijo</option></select></label>
              {editingPriceItem.pricingMode === 'discount' && <label className="text-xs font-semibold text-[var(--ink-muted)]">Descuento<input aria-label={`Descuento para ${editingPriceProduct.name}`} type="number" min="0" max="100" step="0.5" value={editingPriceItem.discountPercent ?? 0} disabled={!canWrite || bulkBusy} onChange={event => updateItem(editingPriceProduct.id, { discountPercent: Number(event.target.value) })} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>}
              {editingPriceItem.pricingMode === 'fixed' && <label className="text-xs font-semibold text-[var(--ink-muted)]">Precio fijo<MoneyInput aria-label={`Precio fijo para ${editingPriceProduct.name}`} min="0" value={editingPriceItem.fixedPrice ?? 0} disabled={!canWrite || bulkBusy} onChange={event => updateItem(editingPriceProduct.id, { fixedPrice: Number(event.target.value) })} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]" /></label>}
              <label className="text-xs font-semibold text-[var(--ink-muted)]">Disponibilidad<select aria-label={`Disponibilidad para ${editingPriceProduct.name}`} value={editingPriceItem.availability} disabled={!canWrite || bulkBusy} onChange={event => updateItem(editingPriceProduct.id, { availability: event.target.value as PriceListItem['availability'] })} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-sm text-[var(--ink)]"><option value="in_stock">Disponible</option><option value="on_order">Por pedido</option></select></label>
            </div>
            <div className="rounded-xl bg-[var(--surface-2)] p-3 text-sm"><p>Precio revendedor <strong className="float-right">{formatCurrency(editingResellerPrice)}</strong></p><p className="mt-1">Ganancia <strong className="float-right">{editingPriceEconomics?.purchaseCost == null ? '—' : formatCurrency(editingResellerPrice - editingPriceEconomics.purchaseCost)}</strong></p></div>
          </div> : <div className="space-y-3 p-4"><p className="text-sm text-[var(--ink-muted)]">Este producto todavía está fuera de la lista. Agregalo para cambiar el precio y la disponibilidad.</p><button type="button" disabled={!canWrite || bulkBusy} onClick={() => toggleProduct(editingPriceProduct)} className="min-h-11 w-full rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">Agregar a la lista</button></div>}
        </section>
      </div>
    )}

    {displayMode === 'page' && pageTab === 'prices' && itemsDirty && (
      <div role="status" className="fixed inset-x-3 bottom-[calc(16px+env(safe-area-inset-bottom))] z-[110] mx-auto flex w-[calc(100%_-_1.5rem)] max-w-lg items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-1)] px-4 py-3 shadow-xl sm:hidden">
        <span className="text-xs font-semibold text-[var(--ink-muted)]">Cambios sin guardar</span>
        <button type="button" onClick={() => void handleSave()} disabled={!canWrite || saving || bulkBusy} className="min-h-10 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">{saving ? 'Guardando…' : 'Guardar lista'}</button>
      </div>
    )}

    {displayMode === 'page' && pageTab === 'prices' && !itemsDirty && selectedPriceProducts.length > 0 && (
      <div role="toolbar" aria-label="Acciones para productos elegidos" className="fixed inset-x-2 bottom-[calc(16px+env(safe-area-inset-bottom))] z-[110] mx-auto w-[calc(100%_-_1rem)] max-w-5xl rounded-2xl border border-[var(--line)] bg-[var(--surface-1)] p-3 shadow-2xl sm:bottom-4">
        <div className="grid grid-cols-2 gap-2 sm:hidden">
          <div className="col-span-2 flex items-center justify-between gap-3">
            <span className="whitespace-nowrap px-1 text-sm font-bold text-[var(--ink)]">{selectedPriceProducts.length} elegidos</span>
            <button type="button" onClick={() => setSelectedPriceProductIds(new Set())} disabled={bulkBusy} className="min-h-11 whitespace-nowrap rounded-lg px-3 text-sm font-semibold text-[var(--ink-muted)] disabled:opacity-40">Cancelar</button>
          </div>
          <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedAddIds.length === 0} onClick={() => requestBulkConfirmation('add', selectedProductIds)} className="min-h-11 whitespace-nowrap rounded-lg bg-[var(--primary)] px-2 text-xs font-semibold text-[var(--primary-ink)] disabled:opacity-40">Agregar a la lista</button>
          <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedRemoveIds.length === 0} onClick={() => requestBulkConfirmation('remove', selectedProductIds)} className="min-h-11 whitespace-nowrap rounded-lg border border-[var(--line)] px-2 text-xs font-semibold text-[var(--ink)] disabled:opacity-40">Quitar de la lista</button>
          <button type="button" aria-expanded={bulkActionsMenuOpen} onClick={() => setBulkActionsMenuOpen(open => !open)} className="col-span-2 min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--ink)]">{bulkActionsMenuOpen ? 'Menos acciones' : 'Más acciones'}</button>
          {bulkActionsMenuOpen && <div role="group" aria-label="Más acciones para productos elegidos" className="col-span-2 grid grid-cols-2 gap-2">
            <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedAvailableIds.length === 0} onClick={() => { setBulkActionsMenuOpen(false); requestBulkConfirmation('in_stock', selectedProductIds); }} className="min-h-11 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold text-[var(--ink)] disabled:opacity-40">Disponible</button>
            <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedOnOrderIds.length === 0} onClick={() => { setBulkActionsMenuOpen(false); requestBulkConfirmation('on_order', selectedProductIds); }} className="min-h-11 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold text-[var(--ink)] disabled:opacity-40">Por pedido</button>
            <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || marginRulesSaveStatus !== 'saved' || selectedMarginApplyIds.length === 0} onClick={() => { setBulkActionsMenuOpen(false); requestMarginPriceApply(selectedMarginApplyIds); }} className="col-span-2 min-h-11 whitespace-nowrap rounded-lg bg-[var(--accent)] px-2 text-xs font-semibold text-[var(--accent-ink)] disabled:opacity-40">Aplicar ganancia sugerida ({selectedMarginApplyIds.length})</button>
          </div>}
        </div>
        <div className="hidden items-center gap-2 sm:flex sm:flex-nowrap sm:justify-center">
          <span className="mr-auto whitespace-nowrap px-1 text-sm font-bold text-[var(--ink)]">{selectedPriceProducts.length} elegidos</span>
          <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedRemoveIds.length === 0} onClick={() => requestBulkConfirmation('remove', selectedProductIds)} className="min-h-11 whitespace-nowrap rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-40">Quitar de la lista</button>
          <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedAddIds.length === 0} onClick={() => requestBulkConfirmation('add', selectedProductIds)} className="min-h-11 whitespace-nowrap rounded-lg bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-ink)] disabled:opacity-40">Agregar a la lista</button>
          <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedAvailableIds.length === 0} onClick={() => requestBulkConfirmation('in_stock', selectedProductIds)} className="min-h-11 whitespace-nowrap rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-40">Disponible</button>
          <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || selectedOnOrderIds.length === 0} onClick={() => requestBulkConfirmation('on_order', selectedProductIds)} className="min-h-11 whitespace-nowrap rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--ink)] disabled:opacity-40">Por pedido</button>
          <button type="button" disabled={!canWrite || bulkBusy || itemsDirty || marginRulesSaveStatus !== 'saved' || selectedMarginApplyIds.length === 0} onClick={() => requestMarginPriceApply(selectedMarginApplyIds)} className="min-h-11 whitespace-nowrap rounded-lg bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-ink)] disabled:opacity-40">Aplicar ganancia sugerida ({selectedMarginApplyIds.length})</button>
          <button type="button" onClick={() => setSelectedPriceProductIds(new Set())} disabled={bulkBusy} className="min-h-11 whitespace-nowrap rounded-lg px-3 text-xs font-semibold text-[var(--ink-muted)] disabled:opacity-40">Cancelar</button>
        </div>
      </div>
    )}

    {displayMode === 'page' && pageTab === 'prices' && bulkUndo && (
      <div role="status" className="fixed inset-x-3 bottom-[calc(16px+env(safe-area-inset-bottom))] z-[110] mx-auto flex w-fit max-w-[calc(100%_-_1.5rem)] items-center gap-3 rounded-xl bg-[var(--ink)] px-4 py-3 text-sm font-semibold text-[var(--surface-1)] shadow-xl sm:bottom-4">
        <span>{bulkUndo.type === 'remove' ? 'Productos quitados de la lista.' : bulkUndo.type === 'add' ? 'Productos agregados a la lista.' : bulkUndo.type === 'prices' ? 'Precios sugeridos aplicados.' : 'Disponibilidad actualizada.'}</span>
        <button type="button" onClick={() => void handleUndoPriceListBulk()} disabled={bulkBusy} className="rounded-md bg-[var(--surface-1)] px-3 py-1.5 font-bold text-[var(--ink)] disabled:opacity-50">Deshacer</button>
      </div>
    )}

    <Modal
      isOpen={supplierCategoryOrganizationOpen}
      onClose={() => { if (!supplierCategoryOrganizationBusy) setSupplierCategoryOrganizationOpen(false); }}
      title="Ordenar en mis categorías"
      className="w-[calc(100%_-_1rem)] max-w-2xl"
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-[var(--ink-muted)]">La propuesta agrupa los productos por proveedor y categoría de origen. Revisá cada destino; solo se aplicará al confirmar.</p>
        <div className="max-h-[55dvh] space-y-3 overflow-y-auto">
          {supplierCategoryReviewGroups.map(group => <label key={group.key} className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-3 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,1fr)] sm:items-center">
            <span className="min-w-0"><span className="block truncate text-sm font-semibold text-[var(--ink)]">{group.supplierName} · {group.sourceCategory}</span><span className="mt-1 block text-xs text-[var(--ink-muted)]">{group.productCount} producto{group.productCount === 1 ? '' : 's'}</span></span>
            <select aria-label={`Categoría para ${group.supplierName} · ${group.sourceCategory}`} value={supplierCategorySelections[group.key] ?? ''} onChange={event => setSupplierCategorySelections(current => ({ ...current, [group.key]: event.target.value }))} disabled={supplierCategoryOrganizationBusy} className="min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-3 text-sm text-[var(--ink)]"><option value="">Elegí una categoría…</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select>
          </label>)}
        </div>
        {supplierCategoryOrganizationError && <p role="alert" className="text-sm font-semibold text-[var(--danger-ink)]">{supplierCategoryOrganizationError}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => setSupplierCategoryOrganizationOpen(false)} disabled={supplierCategoryOrganizationBusy} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold text-[var(--ink)] disabled:opacity-50">Cancelar</button>
          <button type="button" onClick={() => void handleApplySupplierCategoryOrganization()} disabled={!canWrite || supplierCategoryOrganizationBusy || supplierCategoryReviewGroups.length === 0} className="min-h-11 rounded-xl bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-50">{supplierCategoryOrganizationBusy ? 'Aplicando categorías…' : 'Aplicar categorías'}</button>
        </div>
      </div>
    </Modal>

    <Modal
      isOpen={bulkConfirmation !== null}
      onClose={() => { if (!bulkBusy) { setBulkConfirmation(null); setBulkProgress(null); setBulkError(null); } }}
      title="Confirmar cambios en la lista"
      className="w-[calc(100%_-_1rem)] max-w-lg"
    >
      {bulkConfirmation && (
        <div className="space-y-4">
          <p className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 text-sm leading-relaxed text-[var(--ink)]">
            {bulkConfirmation.action === 'remove' && <>Vas a quitar <strong>{bulkConfirmation.productIds.length.toLocaleString('es-AR')} producto{bulkConfirmation.productIds.length === 1 ? '' : 's'}</strong> de la lista de revendedores. No se borran de tu stock.</>}
            {bulkConfirmation.action === 'add' && <>Vas a agregar <strong>{bulkConfirmation.productIds.length.toLocaleString('es-AR')} producto{bulkConfirmation.productIds.length === 1 ? '' : 's'}</strong> a la lista de revendedores.</>}
            {bulkConfirmation.action === 'in_stock' && <>Vas a marcar <strong>{bulkConfirmation.productIds.length.toLocaleString('es-AR')} producto{bulkConfirmation.productIds.length === 1 ? '' : 's'}</strong> como disponibles en la lista de revendedores.</>}
            {bulkConfirmation.action === 'on_order' && <>Vas a marcar <strong>{bulkConfirmation.productIds.length.toLocaleString('es-AR')} producto{bulkConfirmation.productIds.length === 1 ? '' : 's'}</strong> como «Por pedido» en la lista de revendedores.</>}
          </p>
          {bulkProgress && <p role="status" aria-live="polite" className="text-sm text-[var(--ink-muted)]">Guardando {bulkProgress.completed.toLocaleString('es-AR')} de {bulkProgress.total.toLocaleString('es-AR')} productos…</p>}
          {bulkError && <p role="alert" className="text-sm font-semibold text-[var(--danger-ink)]">{bulkError}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => { if (!bulkBusy) { setBulkConfirmation(null); setBulkProgress(null); setBulkError(null); } }} disabled={bulkBusy} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold text-[var(--ink)] disabled:opacity-45">Cancelar</button>
            <button type="button" onClick={() => void handleApplyBulkConfirmation()} disabled={!canWrite || bulkBusy} className="min-h-11 rounded-xl bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-45">
              {bulkBusy ? 'Guardando…' : bulkError ? 'Reintentar' : bulkConfirmation.action === 'remove' ? 'Quitar de la lista' : bulkConfirmation.action === 'add' ? 'Agregar a la lista' : bulkConfirmation.action === 'in_stock' ? 'Marcar disponible' : 'Marcar por pedido'}
            </button>
          </div>
        </div>
      )}
    </Modal>

    <Modal
      isOpen={marginApplyConfirmation !== null}
      onClose={() => { if (!bulkBusy) { setMarginApplyConfirmation(null); setMarginApplyError(null); } }}
      title="Confirmar precios sugeridos"
      className="w-[calc(100%_-_1rem)] max-w-lg"
    >
      {marginApplyConfirmation && <div className="space-y-4">
        <p className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 text-sm leading-relaxed text-[var(--ink)]">
          Vas a actualizar el precio para revendedores de <strong>{marginApplyConfirmation.nextItems.length.toLocaleString('es-AR')} producto{marginApplyConfirmation.nextItems.length === 1 ? '' : 's'}</strong> según los escalones y excepciones guardados. El precio minorista, el costo y el stock no cambian.
        </p>
        {bulkProgress && <p role="status" aria-live="polite" className="text-sm text-[var(--ink-muted)]">Aplicando {bulkProgress.completed.toLocaleString('es-AR')} de {bulkProgress.total.toLocaleString('es-AR')} precios…</p>}
        {marginApplyError && <p role="alert" className="text-sm font-semibold text-[var(--danger-ink)]">{marginApplyError}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => { if (!bulkBusy) { setMarginApplyConfirmation(null); setMarginApplyError(null); } }} disabled={bulkBusy} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold text-[var(--ink)] disabled:opacity-45">Cancelar</button>
          <button type="button" onClick={() => void handleConfirmMarginPriceApply()} disabled={!canWrite || bulkBusy} className="min-h-11 rounded-xl bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-ink)] disabled:opacity-45">{bulkBusy ? 'Aplicando…' : 'Aplicar precios sugeridos'}</button>
        </div>
      </div>}
    </Modal>

    <Modal
      isOpen={removalSupplier !== null}
      onClose={() => closeSupplierRemoval()}
      title="Quitar productos importados"
      className="w-[calc(100%_-_1rem)] max-w-lg"
    >
      {removalSupplier && removalPreview && (
        <div data-testid="supplier-remove-confirm-dialog" className="space-y-4">
          <div className="rounded-xl border border-[var(--danger-line)] bg-[var(--danger-surface)] p-4 text-sm text-[var(--ink)]">
            <p className="font-semibold">Importación de {removalSupplier.name}</p>
            <p className="mt-2">
              Se quitarán {removalPreview.products.toLocaleString('es-AR')} productos de la lista: {removalPreview.deletableProducts.toLocaleString('es-AR')} se borrarán, {removalPreview.protectedProducts.toLocaleString('es-AR')} con ventas, pedidos, encargos o movimientos se ocultarán y desvincularán sin borrarse.
            </p>
            <p className="mt-2">
              También se eliminarán {removalPreview.photosToDelete.toLocaleString('es-AR')} foto{removalPreview.photosToDelete === 1 ? '' : 's'} del proveedor y {removalPreview.emptyCategoriesToDelete.toLocaleString('es-AR')} categoría{removalPreview.emptyCategoriesToDelete === 1 ? '' : 's'} que queden vacías.
            </p>
          </div>
          <label className="block text-sm font-semibold text-[var(--ink)]">
            Escribí <span className="font-bold">{removalSupplier.name}</span> para confirmar.
            <input
              type="text"
              autoComplete="off"
              value={removalTypedName}
              onChange={event => setRemovalTypedName(event.target.value)}
              disabled={removalBusy}
              aria-label="Nombre del proveedor para confirmar"
              className="mt-2 min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--surface-1)] px-3 font-normal text-[var(--ink)] outline-none focus:border-[var(--danger-ink)] focus:ring-2 focus:ring-[var(--danger-ink)]/20"
            />
          </label>
          {removalProgress && (
            <p role="status" aria-live="polite" className="text-sm font-semibold text-[var(--ink-muted)]">
              {removalBusy ? 'Quitando' : 'Progreso'}: {removalProgress.done.toLocaleString('es-AR')} de {removalProgress.total.toLocaleString('es-AR')} productos.
            </p>
          )}
          {removalError && <p role="alert" className="text-sm font-semibold text-[var(--danger-ink)]">{removalError}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => closeSupplierRemoval()} disabled={removalBusy} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold text-[var(--ink)] disabled:opacity-50">Cancelar</button>
            <button
              type="button"
              data-testid="confirm-remove-supplier-import"
              onClick={() => void handleRemoveSupplierImport()}
              disabled={!canWrite || removalBusy || removalPreview.products === 0 || removalTypedName.trim().toLocaleLowerCase('es-AR') !== removalSupplier.name.trim().toLocaleLowerCase('es-AR')}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--danger-ink)] px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-45"
            >
              {removalBusy && <Loader2 size={16} className="animate-spin" />}
              {removalBusy ? 'Quitando…' : `Quitar ${removalPreview.products.toLocaleString('es-AR')} productos`}
            </button>
          </div>
        </div>
      )}
    </Modal>

    <Modal
      isOpen={pdfPreview !== null}
      onClose={() => setPdfPreview(null)}
      title="Vista previa de lista para revendedores"
      className="h-[100dvh] max-h-[100dvh] w-full max-w-6xl rounded-none sm:h-[calc(100dvh_-_2rem)] sm:max-h-[calc(100dvh_-_2rem)] sm:w-[calc(100%_-_2rem)] sm:rounded-2xl"
    >
      {pdfPreview && (
        <div className="flex h-full min-h-0 flex-col gap-3">
          <div className="flex flex-col gap-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-slate-600 dark:text-slate-300">Revisá el documento o abrilo con el visor de tu dispositivo.</p>
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <a href={pdfPreview.url} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
                <Eye size={17} /> Abrir PDF
              </a>
              <a href={pdfPreview.url} download={pdfPreview.fileName} className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#365fad] px-3 py-2 text-sm font-semibold text-white">
                <Download size={17} /> Descargar
              </a>
            </div>
          </div>
          <iframe src={pdfPreview.url} title="Vista previa de la lista para revendedores" className="hidden min-h-0 flex-1 rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 sm:block" />
          <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-dashed border-slate-300 p-6 text-center dark:border-slate-700 sm:hidden">
            <p className="max-w-sm text-sm text-slate-600 dark:text-slate-300">En celulares, usá <strong>Abrir PDF</strong> para verlo con el visor del dispositivo.</p>
          </div>
        </div>
      )}
    </Modal>
    </ResellerPortal>
    </>
  );
}
