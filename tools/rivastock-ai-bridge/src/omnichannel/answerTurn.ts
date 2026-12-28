import { buildAgentPrompt, codexModelId, generateCatalogBotAnswer } from './generate.ts';
import { groundedQuickReply } from './quickReply.ts';
import { agentTextModel, type AgentHistoryMessage, type CatalogBotProduct, type CatalogBotSource, type CatalogBotSkill } from './types.ts';
import type { CodexModelId } from '../types.ts';

export type CodexGenerate = (input: {
  prompt: string; model: CodexModelId; signal: AbortSignal; effort?: 'low' | 'xhigh';
}) => Promise<string>;

export function hasSupportedPrices(answer: string, products: CatalogBotProduct[]): boolean {
  const allowed = new Set(products.flatMap(p => typeof p.price === 'number' ? [p.price] : []));
  const amounts = [...answer.matchAll(/\$\s*(\d(?:[\d.,]*\d)?)|(\d(?:[\d.,]*\d)?)\s*(?:pesos|ARS)\b/gi)];
  return amounts.every(m => {
    const raw = (m[1] ?? m[2]).replace(/[.,](\d{2})$/, '.$1');
    const value = Number(raw.includes('.') && /\.\d{2}$/.test(raw) ? raw.replace(/\.(?=.*\.)/g,'') : raw.replace(/[.,]/g,''));
    return Number.isFinite(value) && allowed.has(value);
  });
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
