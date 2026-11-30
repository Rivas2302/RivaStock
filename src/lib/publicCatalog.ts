import type {
  CatalogChannel,
  PublicCatalogProduct,
  PublicResellerCatalog,
  PublicResellerSupplierRound,
} from '../types';
import { getCatalogOrderAnalyticsContext } from './catalogAnalytics';
import { supabase } from './supabase';
import { shouldNotifyPublicOrderOwner } from './publicCatalogNotification';

type PublicProductPayload = Partial<PublicCatalogProduct> & Pick<PublicCatalogProduct, 'id' | 'name'>;

const normalizePublicProduct = (payload: PublicProductPayload): PublicCatalogProduct => ({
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
});

export async function getPublicCatalogProducts(slug: string): Promise<PublicCatalogProduct[]> {
  const { data, error } = await supabase.rpc('get_public_catalog_products', { p_slug: slug });
  if (error) throw new Error(`[get_public_catalog_products] ${error.message}`);
  return (Array.isArray(data) ? data : []).map((product) => normalizePublicProduct(product as PublicProductPayload));
}

export async function resolvePublicCatalogSlug(slug: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('resolve_public_catalog_slug', { p_slug: slug });
  if (error) throw new Error(`[resolve_public_catalog_slug] ${error.message}`);
  return typeof data === 'string' && data.trim() ? data : null;
}

export async function getPublicCatalogProduct(slug: string, productId: string): Promise<PublicCatalogProduct | null> {
  const { data, error } = await supabase.rpc('get_public_catalog_product', {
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

export async function getResellerCatalogStatus(slug: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('get_reseller_catalog_status', { p_slug: slug });
  if (error) throw new Error(`[get_reseller_catalog_status] ${error.message}`);
  return Boolean((data as { enabled?: boolean } | null)?.enabled);
}

export async function unlockResellerCatalog(slug: string, accessCode: string): Promise<PublicResellerCatalog> {
  const { data, error } = await supabase.rpc('unlock_reseller_catalog', {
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
  const { data, error } = await supabase.rpc('get_public_reseller_buying_policy', {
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
  const { data, error } = await supabase.rpc('get_public_reseller_supplier_rounds', {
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
