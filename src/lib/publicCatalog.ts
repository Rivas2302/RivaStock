import type {
  CatalogConfig,
  CatalogChannel,
  Category,
  PublicCatalogProduct,
  PublicResellerCatalog,
  PublicResellerSupplierRound,
} from '../types';
import { getCatalogOrderAnalyticsContext } from './catalogAnalytics';
import { fromDb } from './db';
import { publicSupabase, supabase } from './supabase';
import { shouldNotifyPublicOrderOwner } from './publicCatalogNotification';
import { withProductVariant, type ProductVariant } from './productVariants';

type PublicProductPayload = Partial<PublicCatalogProduct> & Pick<PublicCatalogProduct, 'id' | 'name'> & {
  variant?: ProductVariant | null;
};

const normalizePublicProduct = (payload: PublicProductPayload): PublicCatalogProduct => {
  const product: PublicCatalogProduct = {
    id: payload.id,
    name: payload.name,
    categoryId: payload.categoryId ?? '',
    category: payload.category ?? '',
    purchasePrice: 0,
    salePrice: Number(payload.salePrice ?? 0),
    stock: Number(payload.stock ?? 0),
    minStock: 0,
    imageUrl: payload.imageUrl,
    images: payload.images ?? [],
    showInCatalog: true,
    description: payload.description,
    ownerUid: '',
    createdAt: payload.createdAt ?? '',
    updatedAt: '',
    availability: payload.availability ?? 'out_of_stock',
  };
  return payload.variant ? withProductVariant(product, payload.variant) : product;
};

const PUBLIC_CATALOG_CONFIG_COLUMNS = [
  'id', 'user_id', 'slug', 'enabled', 'allow_orders', 'business_name', 'tagline', 'about_text',
  'logo_url', 'primary_color', 'accent_color', 'banner_color', 'announcement_color', 'font_style',
  'layout', 'show_prices', 'show_stock', 'show_stock_quantity', 'show_out_of_stock',
  'whatsapp_number', 'contact_email', 'instagram_url', 'facebook_url', 'welcome_message',
  'presentation', 'category_photo_overrides', 'category_photos_enabled', 'reseller_category_settings', 'updated_at',
].join(',');

function sharePendingRead<T>(read: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const pending = new Map<string, Promise<T>>();
  return key => {
    const current = pending.get(key);
    if (current) return current;
    const request = read(key).finally(() => { pending.delete(key); });
    pending.set(key, request);
    return request;
  };
}

export const getPublicCatalogConfig = sharePendingRead(async (slug): Promise<CatalogConfig | null> => {
  const { data, error } = await publicSupabase
    .from('catalog_config')
    .select(PUBLIC_CATALOG_CONFIG_COLUMNS)
    .eq('slug', slug)
    .limit(1);
  if (error) throw new Error(`[getPublicCatalogConfig] ${error.message}`);

  const row = data?.[0] as unknown as Record<string, unknown> | undefined;
  if (!row) return null;
  const config = fromDb<CatalogConfig>(row);

  // New presentation settings already carry the cover. Avoid reading the legacy duplicate.
  if (!config.presentation?.heroImageUrl) {
    const { data: legacyRows, error: legacyError } = await publicSupabase
      .from('catalog_config')
      .select('banner_url')
      .eq('slug', slug)
      .limit(1);
    if (legacyError) throw new Error(`[getPublicCatalogConfig:legacyCover] ${legacyError.message}`);
    const legacyBannerUrl = legacyRows?.[0]?.banner_url;
    config.bannerUrl = typeof legacyBannerUrl === 'string' ? legacyBannerUrl : undefined;
  }

  return config;
});

export const getPublicCatalogCategories = sharePendingRead(async (ownerUid): Promise<Category[]> => {
  const { data, error } = await publicSupabase
    .from('categories')
    .select('*')
    .eq('user_id', ownerUid)
    .order('id', { ascending: true })
    .limit(1_000);
  if (error) throw new Error(`[getPublicCatalogCategories] ${error.message}`);
  return (data ?? []).map(row => fromDb<Category>(row as Record<string, unknown>));
});

async function* readPublicCatalogPages(slug: string, signal?: AbortSignal): AsyncGenerator<PublicCatalogProduct[]> {
  const PAGE_SIZE = 200;
  const seenCursors = new Set<string>();
  let cursor: { createdAt: string; name: string; id: string } | null = null;

  while (true) {
    const request = publicSupabase.rpc('get_public_catalog_products_page', {
      p_slug: slug,
      p_limit: PAGE_SIZE,
      p_after_created_at: cursor?.createdAt ?? null,
      p_after_name: cursor?.name ?? null,
      p_after_id: cursor?.id ?? null,
    });
    const { data, error } = await (signal ? request.abortSignal(signal) : request);
    if (error) throw new Error(`[get_public_catalog_products_page] ${error.message}`);

    const page = data as unknown as {
      items?: unknown;
      hasMore?: unknown;
      nextCursor?: unknown;
    } | null;
    if (!page || !Array.isArray(page.items)) {
      throw new Error('[get_public_catalog_products_page] invalid response');
    }

    yield page.items.map((product) => normalizePublicProduct(product as PublicProductPayload));
    if (page.hasMore !== true) return;

    const nextCursor = page.nextCursor as { createdAt?: unknown; name?: unknown; id?: unknown } | null;
    if (
      !nextCursor
      || typeof nextCursor.createdAt !== 'string'
      || typeof nextCursor.name !== 'string'
      || typeof nextCursor.id !== 'string'
    ) {
      throw new Error('[get_public_catalog_products_page] missing next cursor');
    }

    const cursorKey = `${nextCursor.createdAt}\u0000${nextCursor.name}\u0000${nextCursor.id}`;
    if (seenCursors.has(cursorKey)) {
      throw new Error('[get_public_catalog_products_page] repeated cursor');
    }
    seenCursors.add(cursorKey);
    cursor = { createdAt: nextCursor.createdAt, name: nextCursor.name, id: nextCursor.id };
  }
}

export const getPublicCatalogProducts = sharePendingRead(async (slug): Promise<PublicCatalogProduct[]> => {
  const products: PublicCatalogProduct[] = [];
  for await (const page of readPublicCatalogPages(slug)) products.push(...page);
  return products;
});

export async function getPublicRelatedProducts(
  slug: string,
  product: Pick<PublicCatalogProduct, 'id' | 'categoryId'>,
  signal?: AbortSignal,
): Promise<PublicCatalogProduct[]> {
  const related: PublicCatalogProduct[] = [];
  if (signal?.aborted) return related;
  for await (const page of readPublicCatalogPages(slug, signal)) {
    if (signal?.aborted) break;
    for (const row of page) {
      if (row.id === product.id || row.categoryId !== product.categoryId) continue;
      related.push(row);
      if (related.length === 4) return related;
    }
  }
  return related;
}

export async function resolvePublicCatalogSlug(slug: string): Promise<string | null> {
  const { data, error } = await publicSupabase.rpc('resolve_public_catalog_slug', { p_slug: slug });
  if (error) throw new Error(`[resolve_public_catalog_slug] ${error.message}`);
  return typeof data === 'string' && data.trim() ? data : null;
}

export async function getPublicCatalogProduct(slug: string, productId: string): Promise<PublicCatalogProduct | null> {
  const { data, error } = await publicSupabase.rpc('get_public_catalog_product', {
    p_slug: slug, p_product_id: productId,
  });
  // Permit frontend-first deployment; only a missing RPC uses the legacy
  // catalog. Permission, connection and other server errors must not be hidden.
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    return (await getPublicCatalogProducts(slug)).find(product => product.id === productId) ?? null;
  }
  if (error) throw new Error(`[get_public_catalog_product] ${error.message}`);
  return data ? normalizePublicProduct(data as PublicProductPayload) : null;
}

export async function getPublicCatalogVariants(slug: string, groupId: string): Promise<PublicCatalogProduct[]> {
  const { data, error } = await publicSupabase.rpc('get_public_catalog_variants', {
    p_slug: slug, p_group_id: groupId,
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') return [];
  if (error) throw new Error(`[get_public_catalog_variants] ${error.message}`);
  return Array.isArray(data) ? data.map(row => normalizePublicProduct(row as PublicProductPayload)) : [];
}

export const getResellerCatalogStatus = sharePendingRead(async (slug): Promise<boolean> => {
  const { data, error } = await publicSupabase.rpc('get_reseller_catalog_status', { p_slug: slug });
  if (error) throw new Error(`[get_reseller_catalog_status] ${error.message}`);
  return Boolean((data as { enabled?: boolean } | null)?.enabled);
});

export async function unlockResellerCatalog(slug: string, accessCode: string): Promise<PublicResellerCatalog> {
  const { data, error } = await publicSupabase.rpc('unlock_reseller_catalog', {
    p_slug: slug,
    p_access_code: accessCode,
  });
  if (error) throw new Error(error.message);
  const payload = data as Omit<PublicResellerCatalog, 'products'> & { products?: PublicProductPayload[] };
  return {
    ...payload,
    minimumOrderAmount: Number(payload.minimumOrderAmount ?? 0),
    minimumOrderQuantity: Number(payload.minimumOrderQuantity ?? 0),
    products: (payload.products ?? []).map(normalizePublicProduct),
  };
}

export async function getPublicResellerBuyingPolicy(slug: string, accessCode: string): Promise<string> {
  const { data, error } = await publicSupabase.rpc('get_public_reseller_buying_policy', {
    p_slug: slug,
    p_access_code: accessCode,
  });
  if (error) throw new Error(`[get_public_reseller_buying_policy] ${error.message}`);
  if (typeof data !== 'string') throw new Error('No se pudieron cargar las condiciones de compra.');
  return data;
}

export async function getPublicResellerSupplierRounds(
  slug: string,
  accessCode: string,
): Promise<PublicResellerSupplierRound[]> {
  const { data, error } = await publicSupabase.rpc('get_public_reseller_supplier_rounds', {
    p_slug: slug,
    p_access_code: accessCode,
  });
  if (error) throw new Error(`[get_public_reseller_supplier_rounds] ${error.message}`);
  return (Array.isArray(data) ? data : []).map(value => {
    const round = value as PublicResellerSupplierRound;
    return {
      ...round,
      minimumOrderAmount: Number(round.minimumOrderAmount ?? 0),
      minimumOrderQuantity: Number(round.minimumOrderQuantity ?? 0),
      products: (round.products ?? []).map(product => ({ ...product, salePrice: Number(product.salePrice ?? 0), images: product.images ?? [] })),
    };
  });
}

export async function createPublicResellerSupplierRoundOrder(input: {
  slug: string;
  accessCode: string;
  roundId: string;
  customer: PublicOrderInput['customer'];
  items: PublicOrderInput['items'];
}): Promise<{
  id: string;
  orderCode: string;
  total: number;
  closesAt: string;
  items: Array<{ productName: string; quantity: number; price: number; availability?: string | null }>;
}> {
  const roundOrderPayload = {
    p_slug: input.slug,
    p_access_code: input.accessCode,
    p_round_id: input.roundId,
    p_customer: input.customer,
    p_items: input.items,
  };
  let { data, error } = await supabase.rpc('create_public_reseller_supplier_round_order_with_analytics', {
    ...roundOrderPayload,
    ...getCatalogOrderAnalyticsContext(),
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    ({ data, error } = await supabase.rpc('create_public_reseller_supplier_round_order', roundOrderPayload));
  }
  if (error) throw new Error(error.message);
  const result = data as {
    id: string; orderCode: string; total: number; closesAt: string;
    items: Array<{ productName: string; quantity: number; price: number; availability?: string | null }>;
  };
  return {
    ...result,
    total: Number(result.total),
    items: (result.items ?? []).map(item => ({
      ...item,
      quantity: Number(item.quantity),
      price: Number(item.price),
    })),
  };
}

interface PublicOrderInput {
  slug: string;
  channel: CatalogChannel;
  accessCode?: string;
  customer: {
    name: string;
    phone: string;
    email: string;
    address: string;
    message: string;
    deliveryMethod?: 'pickup' | 'shipping';
  };
  items: { productId: string; quantity: number }[];
}

export async function createPublicCatalogOrder(input: PublicOrderInput): Promise<{
  id: string;
  orderCode: string;
  total: number;
  channel: CatalogChannel;
  items: Array<{ productName: string; quantity: number; price: number; availability?: string | null }>;
}> {
  const orderPayload = {
    p_slug: input.slug,
    p_channel: input.channel,
    p_access_code: input.accessCode ?? '',
    p_customer: input.customer,
    p_items: input.items,
  };
  let { data, error } = await supabase.rpc('create_public_catalog_order_with_analytics', {
    ...orderPayload,
    ...getCatalogOrderAnalyticsContext(),
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    ({ data, error } = await supabase.rpc('create_public_catalog_order', orderPayload));
  }
  if (error) throw new Error(error.message);
  const result = data as {
    id: string; orderCode: string; total: number; channel: CatalogChannel;
    items: Array<{ productName: string; quantity: number; price: number; availability?: string | null }>;
  };
  return {
    ...result,
    total: Number(result.total),
    items: (result.items ?? []).map(item => ({ ...item, quantity: Number(item.quantity), price: Number(item.price) })),
  };
}

export async function notifyPublicOrderOwner(orderId: string): Promise<void> {
  if (typeof window === 'undefined' || !shouldNotifyPublicOrderOwner(window.location.hostname)) return;
  const { error } = await supabase.functions.invoke('send-order-notification', { body: { orderId } });
  if (error) throw new Error('Order notification is unavailable.');
}
