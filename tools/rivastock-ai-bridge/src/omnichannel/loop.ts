import { setTimeout as delay } from 'node:timers/promises';
import { EMBEDDING_MODEL, embedQuery } from '../knowledge/embed.ts';
import { generateCatalogBotAnswer } from './generate.ts';
import { groundedQuickReply } from './quickReply.ts';
import type { CatalogBotProduct, CatalogBotSource } from './types.ts';

interface Task { id: string; question: string }
interface Context { sources: CatalogBotSource[]; products: CatalogBotProduct[] }
export function hasSupportedPrices(answer: string, products: CatalogBotProduct[]): boolean {
  const allowed = new Set(products.flatMap(p => typeof p.price === 'number' ? [p.price] : []));
  const amounts = [...answer.matchAll(/\$\s*(\d(?:[\d.,]*\d)?)|(\d(?:[\d.,]*\d)?)\s*(?:pesos|ARS)\b/gi)];
  return amounts.every(m => {
    const raw = (m[1] ?? m[2]).replace(/[.,](\d{2})$/, '.$1');
    const value = Number(raw.includes('.') && /\.\d{2}$/.test(raw) ? raw.replace(/\.(?=.*\.)/g,'') : raw.replace(/[.,]/g,''));
    return Number.isFinite(value) && allowed.has(value);
  });
}
function clean(text: string): string { return text.replace(/<\|[^<>]{0,80}\|>/g, ' ').slice(0, 1500); }

export async function runOmnichannelLoop(options: {
  endpoint: string; token: string; workerId: string; isStopping: () => boolean; canProcess: () => boolean;
  log: (message: string) => void;
}): Promise<void> {
  async function call<T>(action: string, fields: Record<string, unknown> = {}): Promise<T | null> {
    const response = await fetch(options.endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${options.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, worker_id: options.workerId, ...fields }), signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error('No se pudo procesar el turno de la bandeja.');
    const payload = await response.json() as { data: T | null };
    return payload.data;
  }
  while (!options.isStopping()) {
    try {
      if (!options.canProcess()) { await delay(3000); continue; }
      const task = await call<Task>('claim');
      if (!task) { await delay(3000); continue; }
      try {
        const embedding = await embedQuery(task.question);
        const context = await call<Context>('context', { id: task.id, embedding, model: EMBEDDING_MODEL });
        if (!context || options.isStopping()) continue;
        const question = clean(task.question);
        const sources = context.sources.map(s => ({ title: clean(s.title), section_path: clean(s.section_path), content: clean(s.content) }));
        const products = context.products.map(p => ({ ...p, name: clean(p.name), category: clean(p.category), description: clean(p.description) }));
        const answer = (sources.length || products.length ? groundedQuickReply(question, products) : null)
          ?? await generateCatalogBotAnswer({ question, sources, products });
        if (answer && hasSupportedPrices(answer, context.products)) await call('complete', { id: task.id, answer });
        else {
          options.log('Bandeja IA: no se obtuvo una respuesta respaldada por las fuentes.');
          await call('fail', { id: task.id });
        }
      } catch {
        options.log('Bandeja IA: falló la generación de la sugerencia.');
        await call('fail', { id: task.id }).catch(() => undefined);
      }
    } catch {
      options.log('Bandeja IA temporalmente no disponible.');
      await delay(5000);
    }
  }
}
