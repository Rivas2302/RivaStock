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
  const raw = value.replace(/\s/g, '');
  if (!/^\d[\d.,]*\d?$/.test(raw)) return null;
  const comma = raw.lastIndexOf(',');
  const dot = raw.lastIndexOf('.');
  const decimalAt = Math.max(comma, dot);
  if (decimalAt < 0) return Number(raw);

  const fraction = raw.length - decimalAt - 1;
  const separators = [...raw].filter(character => character === '.' || character === ',').length;
  // In the Argentine display format, a single separator followed by three
  // digits is a thousands separator. Other final groups are decimals.
  const isGrouping = separators === 1 && fraction === 3;
  if (isGrouping || (separators > 1 && fraction === 3)) return Number(raw.replace(/[.,]/g, ''));
  const whole = raw.slice(0, decimalAt).replace(/[.,]/g, '');
  const decimals = raw.slice(decimalAt + 1).replace(/[.,]/g, '');
  return Number(`${whole}.${decimals}`);
}

export function hasSupportedPrices(answer: string, products: CatalogBotProduct[]): boolean {
  const pricePattern = /\$\s*(\d(?:[\d.,]*\d)?)|(?<![\d.,])(\d(?:[\d.,]*\d)?)\s*(?:pesos|ARS)\b/gi;
  const segments = answer.split(/\n+|[!?;]+|\.(?!\d)/).filter(segment => segment.trim());
  for (const segment of segments) {
    const normalized = normalizePriceEvidence(segment);
    const mentions = products.flatMap((product, productIndex) => {
      if (!product.name.trim()) return [];
      const name = normalizePriceEvidence(product.name);
      if (!name) return [];
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`(?:^|\\s)(${escaped})(?=\\s|$)`, 'g');
      return [...normalized.matchAll(pattern)].map(match => ({
        product,
        productIndex,
        start: (match.index ?? 0) + (match[0].length - (match[1]?.length ?? 0)),
        end: (match.index ?? 0) + match[0].length,
        nameLength: name.length,
      }));
    });

    const resolvedMentions = mentions.filter(mention => !mentions.some(other =>
      other.productIndex !== mention.productIndex && other.start <= mention.start && other.end >= mention.end
      && (other.end - other.start) > (mention.end - mention.start)));
    for (const amount of segment.matchAll(pricePattern)) {
      const raw = amount[1] ?? amount[2];
      const value = parseCatalogAmount(raw);
      if (value === null || !Number.isFinite(value)) return false;
      const position = normalizePriceEvidence(segment.slice(0, amount.index ?? 0)).length;
      const nearby = resolvedMentions.map(mention => ({
        ...mention,
        distance: position >= mention.end ? position - mention.end : mention.start - position,
      })).sort((left, right) => left.distance - right.distance || right.nameLength - left.nameLength);
      const closest = nearby[0];
      // A monetary claim must be attached to one identifiable catalogue item.
      // Ambiguous ties fail closed instead of borrowing another variant's price.
      if (!closest || (nearby[1]?.distance === closest.distance && nearby[1]?.productIndex !== closest.productIndex)) return false;
      if (typeof closest.product.price !== 'number' || !Number.isFinite(closest.product.price)
        || Math.abs(value - closest.product.price) > 0.005) return false;
    }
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
  return answer && hasSupportedPrices(answer,input.products) ? answer : null;
}
