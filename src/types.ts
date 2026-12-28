import type { ResellerMarginRules } from './lib/resellerMarginRules';

export type UserRole = 'admin' | 'viewer';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  businessName: string;
  businessNameLower: string;
  currencySymbol: string;
  darkMode: boolean;
  createdAt: string;
  catalogSlug?: string;
  phone?: string;
  email_contact?: string;
  onboardingCompletedAt?: string | null;
}

export interface Category {
  id: string;
  name: string;
  ownerUid: string;
}

export interface PriceRange {
  id: string;
  minPrice: number;
  maxPrice: number | null;
  markupPercent: number;
  ownerUid: string;
}

export interface InventoryOwner {
  id: string;
  ownerUid: string;
  name: string;
  sortOrder: number;
  isPrimary: boolean;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryHolding {
  id: string;
  ownerUid: string;
  productId: string;
  inventoryOwnerId: string;
  stock: number;
  purchaseCost: number;
  minStock: number;
  active: boolean;
  ownerSortOrder?: number;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryOwnerMembership {
  id: string;
  ownerUid: string;
  actorUid: string;
  inventoryOwnerId: string;
  isDefault: boolean;
  canOperate: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryHoldingAllocation {
  holdingId: string;
  inventoryOwnerId: string;
  quantity: number;
}

export interface InventoryHoldingDraft {
  inventoryOwnerId: string;
  stock: number;
  purchaseCost: number;
  minStock: number;
  active: boolean;
}

export interface InventoryOperationSettings {
  ownerUid: string;
  holdingsEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryStockCommand {
  id: string;
  ownerUid: string;
  idempotencyKey: string;
  productId: string;
  productName: string;
  inventoryOwnerId: string;
  inventoryOwnerName: string;
  actorUid: string;
  delta: number;
  reason: string;
  resultingStock: number;
  createdAt: string;
}

export interface PublicInventoryOwnerLabel {
  productId: string;
  inventoryOwnerName: string;
}

export interface Product {
  id: string;
  name: string;
  categoryId: string;
  category: string;
  purchasePrice: number;
  salePrice: number;
  stock: number;
  minStock: number;
  imageUrl?: string;
  images?: string[];
  showInCatalog: boolean;
  catalogOnly?: boolean;
  qaPublishAllowed?: boolean;
  catalogCost?: number | null;
  notes?: string;
  description?: string;
  barcode?: string;
  customFields?: Record<string, string | number | boolean | null>;
  inventoryOwnerId?: string;
  ownerUid: string;
  createdAt: string;
  updatedAt: string;
}

export type PriceListKind = 'reseller';
export type PriceListPricingMode = 'default' | 'discount' | 'fixed';
export type PriceListAvailability = 'in_stock' | 'on_order' | 'out_of_stock';
export type MinimumOrderRule = 'none' | 'amount' | 'quantity' | 'both';
export type CatalogChannel = 'retail' | 'reseller';

export interface PriceList {
  id: string;
  ownerUid: string;
  name: string;
  kind: PriceListKind;
  defaultDiscountPercent: number;
  publicEnabled: boolean;
  accessCodeConfigured: boolean;
  minimumRule: MinimumOrderRule;
  minimumOrderAmount: number;
  minimumOrderQuantity: number;
  buyingPolicy?: string | null;
  minimumProfitMarginPercent: number;
  targetResellerDiscountPercent: number;
  marginRules?: ResellerMarginRules;
  createdAt: string;
  updatedAt: string;
}

export interface PriceListItem {
  id: string;
  ownerUid: string;
  priceListId: string;
  productId: string;
  pricingMode: PriceListPricingMode;
  discountPercent: number | null;
  fixedPrice: number | null;
  availability: PriceListAvailability;
  supplierListId?: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResellerSupplierList {
  id: string;
  ownerUid: string;
  priceListId: string;
  supplierId: string;
  enabled: boolean;
  productIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type ResellerSupplierRoundStatus = 'draft' | 'open' | 'closed';
export type ResellerSupplierRoundOrderStatus = 'received' | 'payment_coordinated' | 'paid' | 'sent_to_supplier' | 'ready';

export interface ResellerSupplierOrderRound {
  id: string;
  ownerUid: string;
  supplierListId: string;
  audienceName: string;
  audienceCodeHash?: string | null;
  closesAt: string;
  minimumOrderAmount: number;
  minimumOrderQuantity: number;
  supplierMinimumOrderAmount: number;
  status: ResellerSupplierRoundStatus;
  createdAt: string;
  updatedAt: string;
  orders: ResellerSupplierRoundOrder[];
}

export interface ResellerSupplierRoundOrder {
  id: string;
  ownerUid: string;
  roundId: string;
  orderId: string;
  resellerName: string;
  resellerPhone: string;
  status: ResellerSupplierRoundOrderStatus;
  itemsSnapshot: Array<{
    productId: string;
    productName: string;
    quantity: number;
    supplierUnitCost: number;
    resellerUnitPrice: number;
  }>;
  supplierTotal: number;
  resellerTotal: number;
  profit: number;
  paidAt: string | null;
  paymentCoordinatedAt: string | null;
  supplierSentAt: string | null;
  readyAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Sale {
  id: string;
  date: string;
  createdAt?: string;
  productId: string;
  productName: string;
  unitPrice: number;
  quantity: number;
  adjustment: number;
  shippingAmount?: number;
  total: number;
  status: 'Pagado' | 'No Pagado' | 'Pendiente';
  paymentMethod?: 'Efectivo' | 'Transferencia' | 'Débito' | 'Crédito' | 'Otro';
  client?: string;
  ownerUid: string;
  items?: {
    productId: string;
    productName: string;
    quantity: number;
    price: number;
    discount?: number;
  }[];
  source?: 'pos' | 'quote' | 'manual';
}

export interface SaleItemSnapshot {
  id: string;
  ownerUid: string;
  saleId?: string;
  saleIdSnapshot: string;
  revision: number;
  lineNumber: number;
  productId?: string;
  productIdSnapshot?: string;
  productNameSnapshot: string;
  quantity: number;
  unitPrice: number;
  unitDiscount: number;
  discountAmount: number;
  adjustmentShare: number;
  lineTotal: number;
  actorUid?: string;
  snapshotSource: 'captured' | 'legacy_runtime' | 'legacy_estimated';
  snapshotReason?: string;
  reversedAt?: string;
  reversalReason?: string;
  createdAt: string;
}

export interface SaleItemAllocation {
  id: string;
  ownerUid: string;
  saleId?: string;
  saleIdSnapshot: string;
  saleItemId: string;
  inventoryHoldingId?: string;
  inventoryOwnerId?: string;
  inventoryOwnerIdSnapshot: string;
  inventoryOwnerNameSnapshot: string;
  productIdSnapshot?: string;
  productNameSnapshot: string;
  quantity: number;
  unitPrice: number;
  unitCost: number;
  discountShare: number;
  adjustmentShare: number;
  revenueShare: number;
  costShare: number;
  allocationSource: 'manual_override' | 'default' | 'priority' | 'legacy_estimated';
  actorUid?: string;
  snapshotReason?: string;
  reversedAt?: string;
  reversalReason?: string;
  createdAt: string;
}

export interface AttributedSaleCommandItem {
  productId: string;
  quantity: number;
  unitPrice: number;
  lineDiscount: number;
  preferredOwnerId?: string;
}

export interface StockMovement {
  id: string;
  ownerUid: string;
  idempotencyKey: string;
  productIdSnapshot?: string;
  productNameSnapshot: string;
  inventoryOwnerIdSnapshot: string;
  inventoryOwnerNameSnapshot: string;
  saleIdSnapshot?: string;
  saleItemId?: string;
  saleItemAllocationId?: string;
  actorUid?: string;
  movementType: 'sale' | 'edit_restore' | 'refund';
  delta: number;
  resultingStock: number;
  unitCostSnapshot: number;
  createdAt: string;
}

export interface CashFlowAllocation {
  id: string;
  ownerUid: string;
  cashFlowId?: string;
  cashFlowIdSnapshot: string;
  saleIdSnapshot: string;
  inventoryOwnerId?: string;
  inventoryOwnerIdSnapshot: string;
  inventoryOwnerNameSnapshot: string;
  amount: number;
  costAmount: number;
  actorUid?: string;
  snapshotSource: string;
  snapshotReason?: string;
  reversedAt?: string;
  reversalReason?: string;
  createdAt: string;
}

export interface StockIntake {
  id: string;
  date: string;
  createdAt?: string;
  productId: string;
  productName: string;
  quantity: number;
  purchasePrice: number;
  supplier?: string;
  notes?: string;
  inventoryOwnerId?: string;
  inventoryOwnerName?: string;
  actorUid?: string;
  idempotencyKey?: string;
  ownerUid: string;
}

export interface CashFlowEntry {
  financialCommandId?: string;
  id: string;
  date: string;
  createdAt?: string;
  type: 'Ingreso' | 'Gasto';
  source: 'Venta' | 'Manual' | 'Gasto';
  description: string;
  category: string;
  amount: number;
  paymentMethod: 'Efectivo' | 'Transferencia' | 'Débito' | 'Crédito' | 'Otro';
  status: 'Pagado' | 'Pendiente';
  saleId?: string;
  ownerUid: string;
  notes?: string;
}

export interface CashClosing {
  id: string;
  ownerUid: string;
  date: string;
  expectedCash: number;
  countedCash: number;
  difference: number;
  notes?: string;
  createdAt: string;
}

export interface AuditEvent {
  id: string;
  ownerUid: string;
  actorUid?: string;
  action: string;
  entityType: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface Order {
  id: string;
  orderCode?: string;
  date: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  customerAddress: string;
  customerMessage?: string;
  items: {
    productId: string;
    productName: string;
    quantity: number;
    price: number;
  }[];
  total: number;
  status: 'Nuevo' | 'En Proceso' | 'Entregado' | 'Cancelado';
  isRead: boolean;
  ownerUid: string;
  channel?: CatalogChannel;
  priceListId?: string | null;
  deliveryMethod?: 'pickup' | 'shipping';
  orderOrigin?: 'catalog' | 'super_offer' | null;
  shippingAmount?: number | null;
  superOfferBatchId?: string | null;
  convertedSaleId?: string | null;
}

export interface PublicCatalogProduct extends Product {
  availability: PriceListAvailability | 'out_of_stock';
}

export interface PublicResellerCatalog {
  enabled: boolean;
  priceListId: string;
  minimumRule: MinimumOrderRule;
  minimumOrderAmount: number;
  minimumOrderQuantity: number;
  products: PublicCatalogProduct[];
}

export interface PublicResellerSupplierRound {
  id: string;
  supplierListId: string;
  supplierName: string;
  audienceName: string;
  closesAt: string;
  minimumOrderAmount: number;
  minimumOrderQuantity: number;
  products: Array<Pick<PublicCatalogProduct, 'id' | 'name' | 'categoryId' | 'category' | 'salePrice' | 'imageUrl' | 'images'>>;
}

export interface ResellerCatalogSettings {
  mode: 'all' | 'categories';
  categoryIds: string[];
  showOtherProducts: boolean;
}

export interface CatalogConfig {
  id: string;
  ownerUid: string;
  businessName: string;
  tagline?: string;
  logoUrl?: string;
  bannerUrl?: string;
  bannerColor?: string;
  announcementColor?: string | null;
  whatsappNumber?: string;
  instagramUrl?: string;
  facebookUrl?: string;
  contactEmail?: string;
  aboutText?: string;
  slug: string;
  showPrices: boolean;
  showOutOfStock: boolean;
  showStock: boolean;
  showStockQuantity: boolean;
  categoryPhotosEnabled?: boolean;
  categoryPhotoOverrides?: Record<string, string>;
  resellerCategorySettings?: ResellerCatalogSettings | null;
  enabled: boolean;
  welcomeMessage: string;
  primaryColor: string;
  accentColor: string;
  allowOrders: boolean;
  layout: 'Grid' | 'List';
  fontStyle: 'Modern' | 'Classic' | 'Rounded';
  presentation?: import('./lib/catalogPresentation').CatalogPresentation;
  updatedAt?: string;
}

export type ModuleKey =
  | 'stock'
  | 'ventas'
  | 'caja'
  | 'ingresos'
  | 'pedidos'
  | 'presupuestos'
  | 'clientes'
  | 'proveedores'
  | 'config';

export type ActionKey = 'read' | 'write' | 'delete';

export type ModulePermissions = Record<ActionKey, boolean>;

export type PermissionMatrix = Record<ModuleKey, ModulePermissions>;

export type StaffRole = 'admin' | 'employee' | 'viewer' | 'custom';

export const ALL_TRUE_PERMISSIONS: PermissionMatrix = {
  stock:        { read: true, write: true, delete: true },
  ventas:       { read: true, write: true, delete: true },
  caja:         { read: true, write: true, delete: true },
  ingresos:     { read: true, write: true, delete: true },
  pedidos:      { read: true, write: true, delete: true },
  presupuestos: { read: true, write: true, delete: true },
  clientes:     { read: true, write: true, delete: true },
  proveedores:  { read: true, write: true, delete: true },
  config:       { read: true, write: true, delete: true },
};

export interface Collaborator {
  id: string;
  ownerUid: string;
  userUid: string;
  email: string;
  displayName?: string;
  permissions: PermissionMatrix;
  rolePreset: StaffRole | null;
  invitationId: string | null;
  createdAt: string;
  revokedAt: string | null;
  isPending: boolean;
}

export interface Invitation {
  id: string;
  ownerUid: string;
  email: string;
  permissions: PermissionMatrix;
  rolePreset: StaffRole | null;
  invitedAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

export interface QuoteItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  availability?: 'immediate' | 'on_order' | 'confirm';
  leadTime?: string;
}

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired';

export interface Quote {
  id: string;
  ownerUid: string;
  number: string;
  clientId: string | null;
  clientName: string;
  clientPhone?: string;
  clientEmail?: string;
  items: QuoteItem[];
  subtotal: number;
  discount: number;
  shippingAmount?: number;
  total: number;
  status: QuoteStatus;
  validDays: 7 | 15 | 30;
  expiresAt: string;
  notes: string;
  internalNotes?: string;
  createdAt: string;
  updatedAt: string;
  convertedToSaleId?: string;
  effectiveStatus?: QuoteStatus;
}

export interface Customer {
  id: string;
  ownerUid: string;
  name: string;
  nameLower: string;
  phone?: string;
  email?: string;
  notes?: string;
  currentBalance: number;
  createdAt: string;
  updatedAt: string;
}

export type TransactionType = 'sale' | 'payment' | 'adjustment';

export interface Supplier {
  id: string;
  ownerUid: string;
  name: string;
  nameLower: string;
  contactName?: string;
  phone?: string;
  email?: string;
  address?: string;
  cuit?: string;
  category?: string;
  notes?: string;
  paymentTerms?: string;
  minimumOrder?: string;
  deliveryMethod?: 'shipping' | 'pickup' | 'both';
  usualLeadTime?: string;
  catalogUrl?: string;
  catalogExchangeRate?: number | null;
  facebookUrl?: string;
  instagramUrl?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerTransaction {
  financialCommandId?: string;
  accountPayment?: boolean;
  id: string;
  ownerUid: string;
  customerId: string;
  type: TransactionType;
  amount: number;
  description: string;
  paymentMethod?: 'Efectivo' | 'Transferencia' | 'Débito' | 'Crédito' | 'Otro';
  relatedSaleId?: string;
  relatedQuoteId?: string;
  date: string;
  createdAt: string;
}

export const PAYMENT_METHODS = ['Efectivo', 'Transferencia', 'Débito', 'Crédito', 'Otro'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

// ─── Reports & Analytics ────────────────────────────────────────────────────

export type ReportRangePreset = 'today' | '7d' | '30d' | 'thisMonth' | 'lastMonth' | 'custom';

export interface ReportFilters {
  preset: ReportRangePreset;
  from: string; // YYYY-MM-DD (local)
  to:   string; // YYYY-MM-DD (local), inclusive
}

export type ReportCollectionStatusFilter = 'all' | 'Pagado' | 'Pendiente' | 'No Pagado';

export interface ReportSelectionFilters {
  categoryId: string;
  holderId: string;
  status: ReportCollectionStatusFilter;
}

export interface ReportFilterOption {
  id: string;
  name: string;
}

export interface ReportKpis {
  /** Suma de los totales finales de tickets cuya fecha de venta cae en el período. */
  totalSales: number;
  transactionCount: number;
  paidCount: number;
  pendingCount: number;
  averageTicket: number;
  /** Saldo actual de los tickets vendidos en el período, neto de cobros parciales. */
  pendingAmount: number;
  /** Dinero que entró en las fechas del período, según la fecha de pago. */
  collectedAmount: number;
  /** Cobrado a la fecha de hoy en los tickets vendidos en el período. */
  collectedToDate: number;
  unitsSold: number;
  costOfGoodsSold: number;
  /** Se calcula solo sobre tickets con costo histórico completo. */
  grossProfit: number;
  costAvailableCount: number;
  costMissingCount: number;
  expenseTotal: number;
  /** Parcial cuando costMissingCount es mayor que cero. */
  netProfit: number;
}

export interface ReportTopProduct {
  productId: string;
  productName: string;
  quantity: number;
  /** Importe final de productos, con descuentos y ajustes asignados; excluye envío. */
  revenue: number;
  grossProfit: number | null;
  costAvailableCount: number;
  costMissingCount: number;
}

export interface ReportPaymentSlice {
  paymentMethod: PaymentMethod | 'Sin especificar';
  total: number;
  /** Cantidad de cobros, no cantidad de tickets. */
  count: number;
}

export interface ReportDailyPoint {
  date: string;
  /** Cobros asentados en la fecha del pago. */
  total: number;
  count: number;
}

/** Una fila por ticket; total aparece una sola vez y coincide con el total final de la venta. */
export interface ReportSaleRow {
  id: string;
  ticketNumber: string;
  date: string;
  productName: string;
  quantity: number;
  unitPrice?: number | null;
  subtotal: number;
  discount: number;
  adjustment: number;
  shipping: number;
  total: number;
  collected: number;
  pending: number;
  paymentMethod: PaymentMethod | 'Sin especificar';
  status: Sale['status'];
  client: string | null;
  source: Sale['source'] | null;
}

export interface ReportHolderRef {
  id: string;
  name: string;
}

export interface ReportProductRow {
  saleId: string;
  ticketNumber: string;
  date: string;
  productId: string | null;
  productName: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  discount: number;
  adjustment: number;
  total: number;
  cost: number | null;
  grossProfit: number | null;
  costAvailable: boolean;
  categoryId: string;
  categoryName: string;
  holders: ReportHolderRef[];
}

export interface ReportReceiptRow {
  id: string;
  date: string;
  saleId: string | null;
  ticketNumber: string | null;
  paymentMethod: PaymentMethod | 'Sin especificar';
  amount: number;
  description: string;
  legacyFallback: boolean;
}

/** Payload completo que devuelve el RPC get_sales_report. */
export interface SalesReportData {
  kpis: ReportKpis;
  shippingCollected: number;
  daily: ReportDailyPoint[];
  byPayment: ReportPaymentSlice[];
  topProducts: ReportTopProduct[];
  sales: ReportSaleRow[];
  products: ReportProductRow[];
  receipts: ReportReceiptRow[];
  range: { from: string; to: string };
}
