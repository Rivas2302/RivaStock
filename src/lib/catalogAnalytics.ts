import { supabase } from './supabase';

export const CATALOG_ANALYTICS_EVENTS = {
  catalogView: 'catalog_view',
  productView: 'product_view',
  productOpen: 'product_open',
  search: 'search',
  categoryFilter: 'category_filter',
  addToCart: 'add_to_cart',
  whatsappClick: 'whatsapp_click',
  shareClick: 'share_click',
  botQuestion: 'bot_question',
  checkoutStart: 'checkout_start',
} as const;

export type CatalogAnalyticsEvent = typeof CATALOG_ANALYTICS_EVENTS[keyof typeof CATALOG_ANALYTICS_EVENTS];
export type CatalogAnalyticsChannel = 'retail' | 'reseller';
export type CatalogAnalyticsRange = 7 | 30 | 90 | 365;
export type CatalogAnalyticsChannelFilter = 'all' | CatalogAnalyticsChannel;

export function getCatalogAnalyticsCategoryId(selectedId: string): string | null {
  const categoryId = selectedId.startsWith('owner:') ? selectedId.slice('owner:'.length) : selectedId;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(categoryId)
    ? categoryId
    : null;
}

export interface CatalogAnalyticsContext {
  sessionId: string;
  device: 'mobile' | 'tablet' | 'desktop' | 'unknown';
  referrerHost: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
}

export interface CatalogAnalyticsSummary {
  visits: number;
  visitors: number;
  productViews: number;
  productOpens: number;
  searches: number;
  categoryFilters: number;
  addToCart: number;
  whatsappClicks: number;
  shares: number;
  botQuestions: number;
  checkoutStarts: number;
  orders: number;
  convertedVisitors: number;
  orderValue: number;
}

export interface CatalogAnalyticsDaily {
  date: string;
  visits: number;
  visitors: number;
  productViews: number;
  addToCart: number;
  whatsappClicks: number;
  orders: number;
}

export interface CatalogAnalyticsFunnelStep {
  event_key: string;
  label: string;
  funnel_order: number;
  events: number;
  sessions: number;
}

export interface CatalogAnalyticsEventTotal {
  event_key: string;
  label: string;
  group_key: string;
  events: number;
  sessions: number;
}

export interface CatalogAnalyticsSource {
  source: string;
  visits: number;
  orders: number;
  visitors: number;
}

export interface CatalogAnalyticsProduct {
  productId: string;
  name: string;
  category: string;
  views: number;
  opens: number;
  cartAdds: number;
  whatsappClicks: number;
  shares: number;
  visitors: number;
  orders: number;
  units: number;
  orderValue: number;
}

export interface CatalogAnalyticsCategory {
  categoryId: string | null;
  name: string;
  productViews: number;
  productOpens: number;
  filterSelections: number;
  cartAdds: number;
  whatsappClicks: number;
  shares: number;
  visitors: number;
  orders: number;
  orderSessions: number;
  units: number;
  orderValue: number;
  products: number;
}

export interface CatalogAnalyticsData {
  slug: string | null;
  trackedSince: string | null;
  summary: CatalogAnalyticsSummary;
  previousSummary: CatalogAnalyticsSummary;
  daily: CatalogAnalyticsDaily[];
  funnel: CatalogAnalyticsFunnelStep[];
  eventTotals: CatalogAnalyticsEventTotal[];
  sources: CatalogAnalyticsSource[];
  devices: Array<{ device: string; visits: number }>;
  categories: CatalogAnalyticsCategory[];
  products: CatalogAnalyticsProduct[];
  hours: Array<{ hour: number; visits: number }>;
  weekdays: Array<{ weekday: number; visits: number }>;
}

const SESSION_KEY = 'rivastock.catalog.analytics.session.v1';
const ATTRIBUTION_KEY = 'rivastock.catalog.analytics.attribution.v1';
const LAST_EVENTS_KEY = 'rivastock.catalog.analytics.last-events.v1';
let inMemorySessionId: string | null = null;
type CatalogAttribution = Pick<CatalogAnalyticsContext, 'referrerHost' | 'utmSource' | 'utmMedium' | 'utmCampaign'>;
let inMemoryAttribution: CatalogAttribution | null = null;

function readSessionStorage(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionStorage(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Analytics is optional; the public catalog must work when storage is disabled.
  }
}

function createUuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.random() * 16 | 0;
    return (character === 'x' ? random : (random & 0x3 | 0x8)).toString(16);
  });
}

function getSessionId(): string {
  const existing = readSessionStorage(SESSION_KEY);
  if (existing) {
    inMemorySessionId = existing;
    return existing;
  }
  if (inMemorySessionId) return inMemorySessionId;
  const sessionId = createUuid();
  inMemorySessionId = sessionId;
  writeSessionStorage(SESSION_KEY, sessionId);
  return sessionId;
}

function getAttribution(): CatalogAttribution {
  if (typeof window === 'undefined') {
    return { referrerHost: null, utmSource: null, utmMedium: null, utmCampaign: null };
  }

  let stored: Record<string, unknown> | null = inMemoryAttribution;
  try {
    const raw = readSessionStorage(ATTRIBUTION_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>;
  } catch {
    stored = null;
  }

  const params = new URLSearchParams(window.location.search);
  const current = {
    referrerHost: (() => {
      try { return document.referrer ? new URL(document.referrer).hostname : null; } catch { return null; }
    })(),
    utmSource: params.get('utm_source')?.slice(0, 100) || null,
    utmMedium: params.get('utm_medium')?.slice(0, 100) || null,
    utmCampaign: params.get('utm_campaign')?.slice(0, 120) || null,
  };
  const hasCampaign = current.utmSource || current.utmMedium || current.utmCampaign;
  const attribution = hasCampaign || !stored
    ? current
    : {
      referrerHost: Object.hasOwn(stored, 'referrerHost')
        ? typeof stored.referrerHost === 'string' ? stored.referrerHost : null
        : current.referrerHost,
      utmSource: typeof stored.utmSource === 'string' ? stored.utmSource : null,
      utmMedium: typeof stored.utmMedium === 'string' ? stored.utmMedium : null,
      utmCampaign: typeof stored.utmCampaign === 'string' ? stored.utmCampaign : null,
    };

  inMemoryAttribution = attribution;
  writeSessionStorage(ATTRIBUTION_KEY, JSON.stringify(attribution));
  return attribution;
}

function getDevice(): CatalogAnalyticsContext['device'] {
  if (typeof window === 'undefined') return 'unknown';
  if (window.matchMedia('(max-width: 640px)').matches) return 'mobile';
  if (window.matchMedia('(max-width: 1024px)').matches) return 'tablet';
  return 'desktop';
}

export function getCatalogAnalyticsContext(): CatalogAnalyticsContext {
  return {
    sessionId: getSessionId(),
    device: getDevice(),
    ...getAttribution(),
  };
}

function createClientEventId(key: string): string | null {
  const now = Date.now();
  let events: Record<string, number> = {};
  try {
    const raw = readSessionStorage(LAST_EVENTS_KEY);
    events = raw ? JSON.parse(raw) as Record<string, number> : {};
  } catch {
    events = {};
  }
  if (typeof events[key] === 'number' && now - events[key] < 20_000) return null;
  const next = Object.fromEntries(Object.entries(events).filter(([, timestamp]) => now - timestamp < 120_000));
  next[key] = now;
  writeSessionStorage(LAST_EVENTS_KEY, JSON.stringify(next));
  return createUuid();
}

export async function trackCatalogEvent(input: {
  slug: string;
  event: CatalogAnalyticsEvent;
  channel: CatalogAnalyticsChannel;
  productId?: string | null;
  categoryId?: string | null;
  categoryKey?: string | null;
}): Promise<void> {
  if (typeof window === 'undefined' || !input.slug) return;
  const dedupeKey = `${input.slug}:${input.event}:${input.channel}:${input.productId ?? ''}:${input.categoryId ?? input.categoryKey ?? ''}`;
  const clientEventId = createClientEventId(dedupeKey);
  if (!clientEventId) return;

  const context = getCatalogAnalyticsContext();
  try {
    await supabase.rpc('record_public_catalog_event_v2', {
      p_slug: input.slug,
      p_client_event_id: clientEventId,
      p_session_id: context.sessionId,
      p_event_key: input.event,
      p_channel: input.channel,
      p_product_id: input.productId ?? null,
      p_category_id: input.categoryId ?? null,
      p_category_key: input.categoryKey ?? null,
      p_device: context.device,
      p_referrer_host: context.referrerHost,
      p_utm_source: context.utmSource,
      p_utm_medium: context.utmMedium,
      p_utm_campaign: context.utmCampaign,
    });
  } catch {
    // Analytics failures must never block catalog browsing or ordering.
  }
}

export async function getCatalogAnalytics(
  from: string,
  to: string,
  channel: CatalogAnalyticsChannelFilter,
): Promise<CatalogAnalyticsData> {
  const parameters = { p_from: from, p_to: to, p_channel: channel };
  const [analyticsResult, breakdownResult] = await Promise.all([
    supabase.rpc('get_catalog_analytics', parameters),
    supabase.rpc('get_catalog_analytics_breakdown', parameters),
  ]);
  if (analyticsResult.error) throw new Error(`[catalog analytics] ${analyticsResult.error.message}`);
  if (breakdownResult.error) throw new Error(`[catalog analytics breakdown] ${breakdownResult.error.message}`);

  const analytics = analyticsResult.data as unknown as Omit<CatalogAnalyticsData, 'categories'>;
  const breakdown = breakdownResult.data as unknown as Pick<CatalogAnalyticsData, 'categories' | 'products'>;
  return { ...analytics, ...breakdown };
}

export function getCatalogOrderAnalyticsContext(): Record<string, string | null> {
  const context = getCatalogAnalyticsContext();
  return {
    p_session_id: context.sessionId,
    p_device: context.device,
    p_referrer_host: context.referrerHost,
    p_utm_source: context.utmSource,
    p_utm_medium: context.utmMedium,
    p_utm_campaign: context.utmCampaign,
  };
}
