import { buildAgentPrompt, codexModelId, generateCatalogBotAnswer } from './generate.ts';
import { groundedQuickReply } from './quickReply.ts';
import { agentTextModel, type AgentHistoryMessage, type CatalogBotProduct, type CatalogBotSource, type CatalogBotSkill } from './types.ts';
import type { CodexModelId } from '../types.ts';

export type CodexGenerate = (input: {
  prompt: string; model: CodexModelId; signal: AbortSignal; effort?: 'low' | 'xhigh';
}) => Promise<string>;

function normalizePriceEvidence(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-AR')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function parseCatalogAmount(value: string): number | null {
  const usesMil = /\s+mil$/i.test(value.trim());
  const raw = value.replace(/\s+mil$/i, '').replace(/\s/g, '');
  if (!/^\d[\d.,]*\d?$/.test(raw)) return null;
  const comma = raw.lastIndexOf(',');
  const dot = raw.lastIndexOf('.');
  const decimalAt = Math.max(comma, dot);
  if (decimalAt < 0) return Number(raw) * (usesMil ? 1000 : 1);

  const fraction = raw.length - decimalAt - 1;
  const separators = [...raw].filter(character => character === '.' || character === ',').length;
  // In the Argentine display format, a single separator followed by three
  // digits is a thousands separator. Other final groups are decimals.
  const isGrouping = separators === 1 && fraction === 3;
  if (isGrouping || (separators > 1 && fraction === 3)) return Number(raw.replace(/[.,]/g, '')) * (usesMil ? 1000 : 1);
  const whole = raw.slice(0, decimalAt).replace(/[.,]/g, '');
  const decimals = raw.slice(decimalAt + 1).replace(/[.,]/g, '');
  return Number(`${whole}.${decimals}`) * (usesMil ? 1000 : 1);
}

type PriceClaim = { value: number; start: number; end: number };
type ProductMention = { productIndex: number; start: number; end: number };
type VariantFamily = { prefix: string; memberIndexes: number[]; aliases: Map<string, number> };

const pricePattern = /(?:\bARS\s*(?:\$\s*)?|\$\s*)(\d(?:[\d.,]*\d)?(?:\s+mil)?)(?:\s*(?:pesos|ARS)\b)?|(\d(?:[\d.,]*\d)?(?:\s+mil)?)\s*(?:pesos|ARS)\b/gi;
const barePricePattern = /\b(?:cuesta(?:n)?|sale(?:n)?|vale(?:n)?|precio(?:\s+(?:es|de))?|a|por)\s*:?\s*(?:a\s+)?(\d(?:[\d.,]*\d)?(?:\s+mil)?)(?!\s*(?:pesos|ARS)\b)/gi;
const itemClauseSeparator = /\s+(?:y|e|o)\s+/i;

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
    const amount = parseCatalogAmount(match[1] ?? '');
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
  const questionNormalized = normalizePriceEvidence(question);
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

function supportedByReferences(claims: PriceClaim[], references: Set<number>, products: CatalogBotProduct[]): boolean {
  if (!references.size) return false;
  for (const productIndex of references) {
    const product = products[productIndex];
    if (typeof product.price !== 'number' || !Number.isFinite(product.price)
      || claims.some(claim => Math.abs(claim.value - product.price!) > 0.005)) return false;
  }
  return true;
}

export function hasSupportedPrices(answer: string, products: CatalogBotProduct[], question = ''): boolean {
  const segments = answer.split(/\n+|[!?;]+|\.(?!\d)/).filter(segment => segment.trim());
  const families = variantFamilies(products);
  for (const segment of segments) {
    const allClaims = priceClaims(segment);
    if (!allClaims) return false;
    if (allClaims.length === 0) continue;
    const allExactMentions = productMentions(segment, products);
    if (unresolvedVariantBase(segment, allExactMentions, families) || hasUnknownProductLabel(segment, products)) return false;

    // One shared amount applies to every explicitly named item in the phrase.
    // This catches a multi-item quote instead of borrowing the nearest item.
    if (allClaims.length === 1) {
      const references = referencesFor(segment, products, families, allExactMentions, question);
      const sharedItemLanguage = /\b(?:ambos|ambas|los dos|las dos|cada uno|cada una|cuestan|salen|valen)\b/i.test(segment);
      if (sharedItemLanguage && references.size < 2) return false;
      if (!supportedByReferences(allClaims, references, products)) return false;
      continue;
    }

    let accountedClaims = 0;
    for (const clause of segment.split(itemClauseSeparator)) {
      const claims = priceClaims(clause);
      if (!claims) return false;
      if (!claims.length) continue;
      accountedClaims += claims.length;
      const exact = productMentions(clause, products);
      if (unresolvedVariantBase(clause, exact, families) || hasUnknownProductLabel(clause, products)) return false;
      const references = referencesFor(clause, products, families, allExactMentions, question);
      if (!supportedByReferences(claims, references, products)) return false;
    }
    if (accountedClaims !== allClaims.length) return false;
  }
  return true;
}

export async function answerTurn(input: {
  question: string; retrievalQuestion: string; history: AgentHistoryMessage[]; sources: CatalogBotSource[];
  products: CatalogBotProduct[]; model: string; memorySummary?: string | null; rules?: string[];
  skills?: CatalogBotSkill[]; preferences?: Array<{key:string;value:string}>;
  generateCodex?: CodexGenerate;
  taskState?: unknown; forceGeneration?: boolean;
  runInference?: <T>(work: () => Promise<T>) => Promise<T>;
}): Promise<string | null> {
  const model = agentTextModel(input.model);
  const codexId = codexModelId(model);
  const notice = input.taskState && typeof input.taskState === 'object' && 'search_notice' in input.taskState
    && typeof input.taskState.search_notice === 'string' ? input.taskState.search_notice : null;
  const quick = !input.forceGeneration && !codexId && !input.rules?.length && !input.skills?.length && !input.preferences?.length && input.retrievalQuestion === input.question
    ? (notice ?? ((input.sources.length || input.products.length) ? groundedQuickReply(input.question,input.products) : null)) : null;
  let answer = quick;
  const run = input.runInference ?? (<T>(work: () => Promise<T>) => work());
  if (!answer && codexId) {
    if (!input.generateCodex) throw new Error('El Bridge no tiene Codex habilitado para responder en la bandeja.');
    const output = await run(() => input.generateCodex!({
      prompt: buildAgentPrompt({...input,model}), model: codexId, effort:'xhigh', signal:AbortSignal.timeout(120_000),
    }));
    const safe = output.trim().replace(/<\|[^<>]{0,80}\|>/g,'').slice(0,1000);
    answer = safe.length >= 2 ? safe : null;
  } else if (!answer && !codexId) {
    answer = await run(() => generateCatalogBotAnswer({...input,model}));
  }
  return answer && hasSupportedPrices(answer,input.products,input.retrievalQuestion) ? answer : null;
}
