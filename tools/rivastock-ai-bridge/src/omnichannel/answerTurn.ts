import { buildAgentPrompt, codexModelId, generateCatalogBotAnswer, photoOfferSearchQuestion } from './generate.ts';
import { conflictingPolicyNotice } from './policyConflict.ts';
import { exactCatalogPriceReply, groundedQuickReply } from './quickReply.ts';
import { agentTextModel, type AgentHistoryMessage, type CatalogBotProduct, type CatalogBotSource, type CatalogBotSkill } from './types.ts';
import type { CodexModelId } from '../types.ts';
import type { ProviderUsage } from './providerUsage.ts';
import type { SemanticPlan } from './semanticConversation.ts';
import type { CustomerContext } from './customerIntelligence.ts';

export type CodexGenerate = (input: {
  prompt: string; model: CodexModelId; signal: AbortSignal; effort?: 'low' | 'medium' | 'high' | 'xhigh';
  onUsage?: (usage: ProviderUsage) => void;
  images?: Array<{id:string;path:string}>;
}) => Promise<string>;

function normalizePriceEvidence(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-AR')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function parseCatalogAmount(value: string): number | null {
  const usesMil = /\s+mil$/i.test(value.trim());
  const raw = value.replace(/\s+mil$/i, '').replace(/\s/g, '');
  // Validate each group before removing separators. A malformed price such as
  // "$2.1.900" must never become the otherwise valid amount 21900.
  const local = /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/;
  const international = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/;
  const numeric = local.test(raw) ? raw.replace(/\./g, '').replace(',', '.')
    : international.test(raw) ? raw.replace(/,/g, '') : null;
  return numeric === null ? null : Number(numeric) * (usesMil ? 1000 : 1);
}

type PriceClaim = { value: number; start: number; end: number };
type ProductMention = { productIndex: number; start: number; end: number };
type VariantFamily = { prefix: string; memberIndexes: number[]; aliases: Map<string, number> };

const pricePattern = /(?:\bARS\s*(?:\$\s*)?|\$\s*)(\d(?:[\d.,]*\d)?(?:\s+mil)?)(?:\s*(?:pesos|ARS)\b)?|(\d(?:[\d.,]*\d)?(?:\s+mil)?)\s*(?:pesos|ARS)\b/gi;
const barePricePattern = /\b(?:cuesta(?:n)?|sale(?:n)?|vale(?:n)?|precio(?:\s+(?:es|de))?|(?:quedan?|est[aá]n?)\s+en|a|por)\s*:?\s*(?:a\s+)?(\d(?:[\d.,]*\d)?(?:\s+mil)?)/gi;
const itemClauseSeparator = /\s+(?:y|e|o)\s+|,\s+(?![$\d]|ARS\b)/i;
const catalogIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isCatalogId(value: unknown): value is string {
  return typeof value === 'string' && catalogIdPattern.test(value);
}

function isCatalogVariant(value: unknown): value is NonNullable<CatalogBotProduct['variant']> {
  if (!value || typeof value !== 'object') return false;
  const variant = value as Record<string, unknown>;
  const validLabel = (part: unknown, max: number): part is string => typeof part === 'string'
    && !!part.trim() && part.length <= max && !/[\u0000-\u001f\u007f]/.test(part);
  return isCatalogId(variant.groupId) && validLabel(variant.name,160)
    && validLabel(variant.attribute,80) && validLabel(variant.value,80);
}

function catalogDisplayName(product: CatalogBotProduct): string {
  const name = product.name.trim();
  if (!product.variant) return name;
  const value = normalizePriceEvidence(product.variant.value);
  const normalizedName = normalizePriceEvidence(name);
  return value && (normalizedName === value || normalizedName.endsWith(' ' + value))
    ? name : `${name} · ${product.variant.attribute.trim()}: ${product.variant.value.trim()}`;
}

const smallCardinals = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciseis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte'];
const quantityWord = '(?:\\d+|cero|uno|una|un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieciseis|diecisiete|dieciocho|diecinueve|veinte|veinti\\w+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos|mil)';
const availabilityCount = new RegExp('\\b' + quantityWord + ' (?:unidad(?:es)? )?disponibles?\\b|\\b(?:hay|tenemos|tengo|contamos con|disponemos de) (?:solo |solamente )?' + quantityWord + ' (?:del|de estos|en stock)\\b');
const trailingCount = new RegExp('\\b(?:hay|tenemos|tengo|tiene|quedan?|es|son) (?:solo |solamente )?' + quantityWord + '$');
const unitQuantity = new RegExp('\\b' + quantityWord + ' unidad(?:es)?\\b');
const stockCount = new RegExp('\\b(?:stock|existencias|cantidad) (?:es |son |de |actual es )(?!(?:un|una)\\b)' + quantityWord + '\\b');

function unitCount(value: string): number | null {
  const count = /^[1-9]\d{0,5}$/.test(value) ? Number(value) : smallCardinals.indexOf(value);
  return count > 0 ? count : null;
}

// Only authorize a standalone wholesale minimum from an applicable, current rule.
// Neither conversation history nor a model-generated quantity can supply this value.
function approvedWholesaleMinimum(text: string, rules: string[], question: string): boolean {
  const line = normalizePriceEvidence(text);
  const units = line.match(/^(?:(?:el )?minimo mayorista(?: de (.+?) es| es)?|por mayor (?:el )?minimo es) (?:de )?(\w+) unidades$/)
    ?? line.match(/^para comprar ([a-z]+(?: [a-z]+){0,4}) por mayor el minimo es de (\w+) unidades(?: con (\w+) no llegas(?: al minimo)?)?$/);
  const named = units ? null : line.match(/^(?:por mayor )?(?:el )?minimo(?: mayorista)? (?:es )?(?:de )?(\w+) ([a-z]+(?: [a-z]+){0,4}?)(?: con (\w+) no llegas(?: al minimo)?)?$/);
  if (!units && !named) return false;
  const category = named?.[2] ?? units?.[1];
  const requested = unitCount(named?.[1] ?? units?.[2] ?? '');
  const repeated = named?.[3] ?? units?.[3];
  if (requested === null) return false;
  const context = ' ' + normalizePriceEvidence(question) + ' ';
  if (!/\b(?:mayorista|mayoristas|por mayor)\b/.test(context)) return false;
  if (category && !context.includes(' ' + category + ' ')) return false;
  if (repeated) {
    // "dos perfumes" and "2 perfumes" refer to the same customer quantity.
    const quantity = unitCount(repeated);
    if (!category || quantity === null || quantity >= requested) return false;
    if (!context.split(' ').some(word => unitCount(word) === quantity
      && context.includes(' ' + word + ' ' + category + ' '))) return false;
  }
  const limits = new Set<number>();
  let matchedCategory = false;
  for (const rule of rules) {
    const line = normalizePriceEvidence(rule);
    if (!/\bmayorista\b/.test(line) || !/\bminimo\b/.test(line)) continue;
    const match = line.match(/^(?:la venta mayorista(?: de (.+?))? requiere un minimo|(?:el )?minimo mayorista(?: de (.+?))? es) de (\w+) unidades$/);
    if (!match) return false;
    const scope = match[1] ?? match[2];
    if (scope && !context.includes(' ' + scope + ' ')) continue;
    if (scope && category && scope !== category) return false;
    if (scope && scope === category) matchedCategory = true;
    const count = unitCount(match[3]);
    if (count === null) return false;
    limits.add(count);
  }
  return (!named || matchedCategory) && limits.size === 1 && limits.has(requested);
}

const explicitCount = new RegExp('\\b(?!una?\\b)' + quantityWord + '\\b');
function unsafeStockQuantity(text: string, products: CatalogBotProduct[], rules: string[], question: string): boolean {
  const normalized = normalizePriceEvidence(text);
  // Availability can disclose a count without using the word "stock".
  if (availabilityCount.test(normalized)) return true;
  if (/\b(?:stock|quedan?|disponib\w*|existencias)\b/.test(normalizePriceEvidence(question) + ' ' + normalized)
    && trailingCount.test(normalized)) return true;
  // A counted wholesale minimum can name the product instead of saying "unidades".
  if (/\bminimo\b/.test(normalized) && /\b(?:mayoristas?|por mayor)\b/.test(normalized + ' ' + normalizePriceEvidence(question))
    && (/\bunidades?\b/.test(normalized) || explicitCount.test(normalized))) {
    return !approvedWholesaleMinimum(text, rules, question);
  }
  if (!/\b(?:stock|quedan?|unidades?|existencias?|cantidades?)\b/i.test(text)) return false;
  if (unitQuantity.test(normalized) || stockCount.test(normalized)) return true;

  // Mask only whole model codes present in the public catalogue, never bare numbers.
  const codes = new Set<string>();
  for (const product of products) {
    if (!isCatalogId(product.id)) continue;
    for (const word of normalizePriceEvidence(product.name).split(' ')) {
      if (/^[a-z]+\d+[a-z0-9]*$/.test(word)) codes.add(word);
    }
  }
  const words = normalized.split(' ');
  return words.some((word, index) =>
    (/\d/.test(word) && !codes.has(word)) ||
    (smallCardinals.includes(word) && (words[index + 1] === 'unidades' || words[index - 1] === 'quedan')));
}

// CodexLocalProvider already extracts the SDK's single text field. Keep legacy
// envelopes for strict validation. Never treat malformed JSON as customer prose.
function codexCatalogPayload(text: string): string {
  if (text.startsWith('{') || text.startsWith('```') || /^\[(?!\[PRODUCTO:)/i.test(text)) return text;
  if (/^(?:null|true|false|undefined|[0-9]+)$/i.test(text) || text.startsWith('"')) return '';
  if (/[{}]/.test(text) || text.includes('```')) return '';
  return JSON.stringify({ message: text });
}

function resolveCatalogPriceReferences(output: string, products: CatalogBotProduct[], showAvailability = false,
  rules: string[] = [], question = ''): string | null {
  const trimmed = output.trim();
  const json = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
    : trimmed;
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || typeof record.message !== 'string') return null;
  const original = record.message.trim();
  if (original.length < 2 || original.length > 1000) return null;

  const catalog = new Map<string, CatalogBotProduct>();
  for (const product of products) {
    if (product.id === undefined || product.id === null) continue;
    if (!isCatalogId(product.id) || catalog.has(product.id.toLowerCase())) return null;
    catalog.set(product.id.toLowerCase(), product);
  }
  const referencePattern = /\[\[PRODUCTO:([0-9a-f-]{36})\]\]/gi;
  // A model can echo a short catalog description after the marker. Discard
  // only an exact match for that ID. Keep the original for all safety checks.
  const withoutReferences = original.replace(referencePattern, '');
  const message = original.replace(
    /(\[\[PRODUCTO:([0-9a-f-]{36})\]\]) [—–-] (\p{L}[\p{L} ]{0,63})(?=\r?(?:\n|$))/giu,
    (line, marker: string, id: string, detail: string) =>
      catalog.get(id.toLowerCase())?.description?.trim() === detail.trim() ? marker : line,
  );
  const references = [...message.matchAll(referencePattern)];
  if (/\[\[|\]\]/.test(withoutReferences)) return null;
  // Each reference occupies its own line. The catalog supplies both the label
  // and the amount, so generated labels cannot be paired with a different ID.
  const used = new Set<string>();
  for (const reference of references) {
    const id = reference[1].toLowerCase();
    const lineStart = message.lastIndexOf('\n', reference.index! - 1) + 1;
    const lineEnd = message.indexOf('\n', reference.index! + reference[0].length);
    const line = message.slice(lineStart, lineEnd < 0 ? undefined : lineEnd).trim();
    if (line !== reference[0] && line !== `• ${reference[0]}` && line !== `- ${reference[0]}`) return null;
    if (used.has(id)) return null;
    used.add(id);
    const product = catalog.get(id);
    if (!product || (product.price != null && (typeof product.price !== 'number' || !Number.isFinite(product.price) || product.price < 0))) return null;
    if (!product.name.trim() || /[\u0000-\u001f\u007f]/.test(product.name)) return null;
    if (product.variant !== undefined && product.variant !== null && !isCatalogVariant(product.variant)) return null;
    const label = catalogDisplayName(product);
    if (/\[\[|\]\]/.test(label) || priceClaims(label)?.length !== 0) return null;
    // Validate each label against its own ID. Distinct variants may share a base name.
    if (product.price != null && !hasSupportedPrices(`${label} · $${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(product.price)}`,
      [{ ...product, name: label }], '', true)) return null;
  }
  if (/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i.test(withoutReferences)) return null;
  if (unsafeStockQuantity(withoutReferences, products, rules, question)) return null;
  const remainingClaims = priceClaims(withoutReferences);
  if (!remainingClaims || remainingClaims.length > 0) return null;
  const rendered = message.replace(referencePattern, (_token, id: string) => {
    const product = catalog.get(id.toLowerCase())!;
    const amount = product.price == null ? '' : ' · $' + new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(product.price);
    const availability = showAvailability ? (product.availability === 'in_stock' ? ' (disponible)' : ' (sin disponibilidad inmediata)') : '';
    return catalogDisplayName(product) + amount + availability;
  });
  return rendered.length >= 2 && rendered.length <= 1000 ? rendered : null;
}

function priceClaims(text: string): PriceClaim[] | null {
  const claims: PriceClaim[] = [];
  for (const match of text.matchAll(pricePattern)) {
    const amount = parseCatalogAmount(match[1] ?? match[2] ?? '');
    if (amount === null || !Number.isFinite(amount)) return null;
    claims.push({ value: amount, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  for (const marker of text.matchAll(/\$|\bARS\b/gi)) {
    const index = marker.index ?? 0;
    if (!claims.some(claim => claim.start <= index && claim.end > index)) return null;
  }
  for (const match of text.matchAll(barePricePattern)) {
    // A suffix like "pesos" was already consumed above. A negative lookahead
    // here can make the engine backtrack from "21.900 pesos" to "21.90".
    const end = (match.index ?? 0) + match[0].length;
    const start = end - match[1].length;
    if (claims.some(claim => start < claim.end && end > claim.start)) continue;
    const amount = parseCatalogAmount(match[1]);
    if (amount === null || !Number.isFinite(amount)) return null;
    claims.push({ value: amount, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  return claims;
}

function productMentions(text: string, products: CatalogBotProduct[]): ProductMention[] {
  const normalized = normalizePriceEvidence(text);
  const matches = products.flatMap((product, productIndex) => {
    const name = normalizePriceEvidence(product.name);
    if (!name) return [];
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?:^|\\s)(${escaped})(?=\\s|$)`, 'g');
    return [...normalized.matchAll(pattern)].map(match => ({
      productIndex,
      start: (match.index ?? 0) + match[0].length - (match[1]?.length ?? 0),
      end: (match.index ?? 0) + match[0].length,
    }));
  });
  return matches.filter(mention => !matches.some(other =>
    other.productIndex !== mention.productIndex && other.start <= mention.start && other.end >= mention.end
    && (other.end - other.start) > (mention.end - mention.start)));
}

function variantFamilies(products: CatalogBotProduct[]): VariantFamily[] {
  const names = products.map(product => normalizePriceEvidence(product.name).split(' ').filter(Boolean));
  const prefixes = new Map<string, Set<number>>();
  for (let left = 0; left < names.length; left += 1) {
    for (let right = left + 1; right < names.length; right += 1) {
      let common = 0;
      while (common < Math.min(names[left].length, names[right].length)
        && names[left][common] === names[right][common]) common += 1;
      if (common < 2) continue;
      const prefix = names[left].slice(0, common).join(' ');
      const members = prefixes.get(prefix) ?? new Set<number>();
      members.add(left);
      members.add(right);
      prefixes.set(prefix, members);
    }
  }
  return [...prefixes.entries()].map(([prefix, memberSet]) => {
    const memberIndexes = [...memberSet];
    const aliasMembers = new Map<string, Set<number>>();
    for (const productIndex of memberIndexes) {
      const suffix = names[productIndex].slice(prefix.split(' ').length);
      if (suffix.length !== 1) continue;
      const indexes = aliasMembers.get(suffix[0]) ?? new Set<number>();
      indexes.add(productIndex);
      aliasMembers.set(suffix[0], indexes);
    }
    const aliases = new Map([...aliasMembers.entries()]
      .filter(([, indexes]) => indexes.size === 1)
      .map(([alias, indexes]) => [alias, [...indexes][0]]));
    return { prefix, memberIndexes, aliases };
  });
}

function unresolvedVariantBase(text: string, exact: ProductMention[], families: VariantFamily[]): boolean {
  const normalized = normalizePriceEvidence(text);
  for (const family of families) {
    const escaped = family.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?:^|\\s)(${escaped})(?=\\s|$)`, 'g');
    for (const match of normalized.matchAll(pattern)) {
      const start = (match.index ?? 0) + match[0].length - (match[1]?.length ?? 0);
      const end = start + family.prefix.length;
      if (!exact.some(mention => mention.start <= start && mention.end > end
        && family.memberIndexes.includes(mention.productIndex))) return true;
    }
  }
  return false;
}

function titleCaseProductCandidates(text: string): string[] {
  const candidates = new Set<string>();
  const patterns = [
    /(?:^|[^\p{L}\d])(?:el|la|los|las|un|una)\s+([\p{Lu}][\p{L}\d-]*(?:\s+[\p{Lu}][\p{L}\d-]*){1,4})/gu,
    /(?:^|[^\p{L}\d])([\p{Lu}][\p{L}\d-]*(?:\s+[\p{Lu}][\p{L}\d-]*){1,4})/gu,
    /(?:^|[^\p{L}\d])(?:el|la|los|las|un|una)\s+([\p{Ll}][\p{L}\d-]*\s+[\p{Lu}][\p{L}\d-]*(?:\s+[\p{Lu}][\p{L}\d-]*){0,3})/gu,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const candidate = normalizePriceEvidence(match[1] ?? '')
        .replace(/^(?:el|la|los|las|un|una)\s+/, '')
        .replace(/\s+(?:ars|pesos|mil)$/i, '');
      if (candidate) candidates.add(candidate);
    }
  }
  return [...candidates];
}

function hasUnknownProductLabel(text: string, products: CatalogBotProduct[]): boolean {
  const names = products.map(product => normalizePriceEvidence(product.name)).filter(Boolean);
  return titleCaseProductCandidates(text).some(candidate =>
    !names.some(name => name === candidate || name.includes(` ${candidate} `)
      || name.startsWith(`${candidate} `) || name.endsWith(` ${candidate}`)));
}

function referencesFor(text: string, products: CatalogBotProduct[], families: VariantFamily[],
  segmentExact: ProductMention[], question: string): Set<number> {
  const references = new Set(productMentions(text, products).map(mention => mention.productIndex));
  const normalized = normalizePriceEvidence(text);
  for (const family of families) {
    const familyInContext = normalizePriceEvidence(question).includes(family.prefix)
      || normalizePriceEvidence(segmentExact.map(item => products[item.productIndex].name).join(' ')).includes(family.prefix);
    if (!familyInContext) continue;
    for (const [alias, productIndex] of family.aliases) {
      const aliasPattern = new RegExp(`(?:^|\\s)(?:el|la|los|las|modelo|color)\\s+${alias}(?=\\s|$)`, 'g');
      if ([...normalized.matchAll(aliasPattern)].length > 0 || normalized.split(' ').includes(alias)) {
        references.add(productIndex);
      }
    }
  }
  return references;
}

function supportedByReferences(claims: PriceClaim[], references: Set<number>, products: CatalogBotProduct[],
  identityBacked: boolean): boolean {
  if (!references.size) return false;
  for (const productIndex of references) {
    const product = products[productIndex];
    if (identityBacked && (!isCatalogId(product.id)
      || products.filter(candidate => candidate.id?.toLowerCase() === product.id!.toLowerCase()).length !== 1
      || (product.variant !== undefined && product.variant !== null && !isCatalogVariant(product.variant)))) return false;
    if (typeof product.price !== 'number' || !Number.isFinite(product.price)
      || claims.some(claim => Math.abs(claim.value - product.price!) > 0.005)) return false;
  }
  return true;
}

// Do not let the one recognized item in a list authorize its unknown
// neighbours. Use the same alias scope as the full sentence.
function supportedQuote(text: string, claims: PriceClaim[], products: CatalogBotProduct[],
  families: VariantFamily[], mentions: ProductMention[], question: string, identityBacked: boolean): boolean {
  const resolve = (part: string) => referencesFor(part, products, families, mentions, question);
  const references = resolve(text);
  if (!supportedByReferences(claims, references, products, identityBacked)) return false;
  if (/\b(?:ambos|ambas|los dos|las dos|cada uno|cada una|cuestan|salen|valen)\b/i.test(text)
    && references.size < 2) return false;

  const beforePrice = text.slice(0, Math.min(...claims.map(claim => claim.start)));
  const parts = beforePrice.split(/\s+(?:y|e|o)\s+|,\s+(?=(?:el|la|los|las|un|una)\s+)/i);
  if (parts.length > 1 && parts.some(part => !resolve(part).size)) return false;
  return true;
}

export function hasSupportedPrices(answer: string, products: CatalogBotProduct[], question = '', requireCatalogIds = false): boolean {
  const segments = answer.split(/\n+|[!?;]+|\.(?![.\d])/).filter(segment => segment.trim());
  const families = variantFamilies(products);
  const identityBacked = requireCatalogIds || products.some(product => isCatalogId(product.id));
  for (const segment of segments) {
    const allClaims = priceClaims(segment);
    if (!allClaims) return false;
    if (allClaims.length === 0) continue;
    const allExactMentions = productMentions(segment, products);
    if (unresolvedVariantBase(segment, allExactMentions, families) || hasUnknownProductLabel(segment, products)) return false;

    // One shared amount applies to every explicitly named item in the phrase.
    // This catches a multi-item quote instead of borrowing the nearest item.
    if (allClaims.length === 1) {
      if (!supportedQuote(segment, allClaims, products, families, allExactMentions, question, identityBacked)) return false;
      continue;
    }

    let accountedClaims = 0;
    let pending: string[] = [];
    for (const part of segment.split(itemClauseSeparator)) {
      const claims = priceClaims(part);
      if (!claims) return false;
      // Keep an unpriced list member attached to the next quote.
      if (!claims.length) { pending.push(part); continue; }
      const clause = [...pending, part].join(' y ');
      pending = [];
      const groupedClaims = clause === part ? claims : priceClaims(clause);
      if (!groupedClaims || groupedClaims.length !== claims.length) return false;
      accountedClaims += claims.length;
      if (!supportedQuote(clause, groupedClaims, products, families, allExactMentions, question, identityBacked)) return false;
    }
    if (accountedClaims !== allClaims.length) return false;
  }
  return true;
}

// Unified context supplies {} or a display-only stock card even on a first
// message. Never parse a price from that text or ignore a different notice.
function redundantPriceContext(state: unknown, products: CatalogBotProduct[]): boolean {
  if (state == null) return true;
  if (typeof state !== 'object' || Array.isArray(state) || Object.getPrototypeOf(state) !== Object.prototype) return false;
  const keys = Object.keys(state);
  if (keys.length === 0) return true;
  if (keys.length !== 1 || keys[0] !== 'search_notice' || !('search_notice' in state) || products.length !== 1) return false;
  const product = products[0];
  if (product.availability !== 'in_stock' || typeof product.price !== 'number'
    || !Number.isFinite(product.price) || product.price < 0) return false;
  // Mirror the single-item output of ai_omni_stock_page and omni_agent_price.
  // Any formatting drift or extra information falls back to inference.
  const amount = new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: Number.isInteger(product.price) ? 0 : 2, maximumFractionDigits: 2,
  }).format(product.price);
  return state.search_notice === 'Te puedo ofrecer estas opciones:\n• ' + product.name + ' · $ ' + amount + ' (disponible)';
}

export async function answerTurn(input: {
  question: string; retrievalQuestion: string; history: AgentHistoryMessage[]; sources: CatalogBotSource[];
  products: CatalogBotProduct[]; model: string; memorySummary?: string | null; rules?: string[];
  skills?: CatalogBotSkill[]; preferences?: Array<{key:string;value:string}>;
  customerMemory?:CustomerContext | null;
  catalogPriceIdentity?: boolean; destination?:string;
  generateCodex?: CodexGenerate;
  effort?: 'low' | 'medium' | 'high' | 'xhigh'; signal?: AbortSignal;
  taskState?: unknown; forceGeneration?: boolean; semanticPlan?: SemanticPlan;
  runInference?: <T>(work: () => Promise<T>) => Promise<T>;
}): Promise<string | null> {
  const policyNotice = conflictingPolicyNotice(input.retrievalQuestion, input.sources);
  if (policyNotice && !input.semanticPlan) return policyNotice;
  const acceptedPhoto = photoOfferSearchQuestion(input.question, input.history);
  if (!input.semanticPlan && acceptedPhoto && input.products.length && input.products.every(product => product.imageUrl === null)) {
    const notice = input.taskState && typeof input.taskState === 'object' && 'search_notice' in input.taskState
      && typeof input.taskState.search_notice === 'string' ? input.taskState.search_notice : '';
    return notice.includes('No puedo compartir fotos')
      ? 'No puedo compartir fotos del catálogo en este momento.'
      : 'No tengo una foto disponible para compartir de esa opción en este momento.';
  }
  const model = agentTextModel(input.model);
  const codexId = codexModelId(model);
  const identityBacked = input.catalogPriceIdentity === true || input.products.some(product => isCatalogId(product.id));
  const notice = input.taskState && typeof input.taskState === 'object' && 'search_notice' in input.taskState
    && typeof input.taskState.search_notice === 'string' ? input.taskState.search_notice : null;
  // An exact, isolated catalog price needs no model call. Any contextual or
  // policy input keeps the normal inference path, including explicit overrides.
  const exact = !input.semanticPlan && !input.forceGeneration && identityBacked && (!input.destination || input.destination === 'atencion')
    && !input.history.length && !input.sources.length && !input.rules?.length && !input.skills?.length
    && !input.preferences?.length && !input.memorySummary && input.retrievalQuestion === input.question
    && redundantPriceContext(input.taskState, input.products)
    ? exactCatalogPriceReply(input.question, input.products) : null;
  const quick = exact ?? (!input.semanticPlan && !input.forceGeneration && !codexId && !input.rules?.length && !input.skills?.length && !input.preferences?.length && input.retrievalQuestion === input.question
    ? (notice ?? ((input.sources.length || input.products.length) ? groundedQuickReply(input.question,input.products,identityBacked) : null)) : null);
  let answer = quick;
  const run = input.runInference ?? (<T>(work: () => Promise<T>) => work());
  if (!answer && codexId) {
    if (!input.generateCodex) throw new Error('El Bridge no tiene Codex habilitado para responder en la bandeja.');
    const timeout=AbortSignal.timeout(120_000);
    const output = await run(() => input.generateCodex!({
      prompt: buildAgentPrompt({...input,model}), model: codexId, effort:input.effort??'xhigh',
      signal:input.signal?AbortSignal.any([input.signal,timeout]):timeout,
    }));
    const safe = output.trim().replace(/<\|[^<>]{0,80}\|>/g,'').trim();
    if (safe.length < 2 || safe.length > (identityBacked ? 6000 : 1000)) return null;
    answer = identityBacked ? codexCatalogPayload(safe) : safe;
  } else if (!answer && !codexId) {
    answer = await run(() => generateCatalogBotAnswer({...input,model}));
  }
  if (!answer) return null;
  const validated = identityBacked
    ? resolveCatalogPriceReferences(quick ? JSON.stringify({ message: answer }) : answer, input.products,
      Boolean(exact || (quick && !notice)), input.rules, input.question)
    : hasSupportedPrices(answer,input.products,input.retrievalQuestion,identityBacked) ? answer : null;
  // This attention turn has no verified order lookup. A negative database
  // assertion is as unsupported as a confirmation of a new order.
  if (validated && (!input.destination || input.destination === 'atencion')
    && /\bno (?:hay|existe|figura|consta) (?:un |una )?(?:compra|pedido|orden) (?:registrad[oa]|cread[oa])\b/.test(normalizePriceEvidence(validated))) {
    return 'Todavía no pude confirmar el pedido. ¿Me pasás los datos para revisarlo?';
  }
  // A price-only answer does not address an accepted photo offer. Avoid claiming
  // an image was sent; the outbox independently checks the product and permission.
  if (validated && acceptedPhoto
    && !/\b(?:foto|imagen)\b/i.test(validated)
    && !/\b(?:rosa|azul|verde|negro|blanco|violeta|gris|amarillo|naranja)\b.*\bo\b.*\?/i.test(validated)) {
    return 'Dale, tengo que verificar la foto antes de pasártela.';
  }
  return validated;
}

