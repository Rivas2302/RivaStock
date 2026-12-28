import { analyzeMedia, warmMedia } from './media.ts';
import { availableParallelism } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { EMBEDDING_MODEL, embedQuery } from '../knowledge/embed.ts';
import { buildAgentPrompt, codexModelId, generateCatalogBotAnswer, summarizeConversationMemory } from './generate.ts';
import { groundedQuickReply } from './quickReply.ts';
import { contextualQuestion } from './context.ts';
import { boundedEmbedding, parseTrainingReply, trainingPrompt, type TrainingTurn } from './training.ts';
import { agentTextModel, type AgentHistoryMessage, type CatalogBotProduct, type CatalogBotSource } from './types.ts';
import type { CodexModelId } from '../types.ts';

interface Task { id: string; question: string; history?: AgentHistoryMessage[]; model?: string; media?: Array<{messageId:string;index:number;kind:string}> }
interface Context { sources: CatalogBotSource[]; products: CatalogBotProduct[]; rules?: string[] }
interface ConversationMemoryState { summary: string; summarizedMessageCount: number; totalMessageCount: number; autoReplyEnabled: boolean }
type CodexGenerate = (input: { prompt: string; model: CodexModelId; signal: AbortSignal; effort?: 'low' | 'xhigh' }) => Promise<string>;
export function hasSupportedPrices(answer: string, products: CatalogBotProduct[]): boolean {
  const allowed = new Set(products.flatMap(p => typeof p.price === 'number' ? [p.price] : []));
  const amounts = [...answer.matchAll(/\$\s*(\d(?:[\d.,]*\d)?)|(\d(?:[\d.,]*\d)?)\s*(?:pesos|ARS)\b/gi)];
  return amounts.every(m => {
    const raw = (m[1] ?? m[2]).replace(/[.,](\d{2})$/, '.$1');
    const value = Number(raw.includes('.') && /\.\d{2}$/.test(raw) ? raw.replace(/\.(?=.*\.)/g,'') : raw.replace(/[.,]/g,''));
    return Number.isFinite(value) && allowed.has(value);
  });
}
function clean(text: string): string { return (typeof text === 'string' ? text : '').replace(/<\|[^<>]{0,80}\|>/g, ' ').slice(0, 1500); }

export async function runOmnichannelLoop(options: {
  endpoint: string; token: string; workerId: string; isStopping: () => boolean; canProcess: () => boolean;
  log: (message: string) => void;
  generateCodex?: CodexGenerate;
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
  const memoryJobs = new Set<Promise<void>>();
  let mediaReady=false, warming=false, nextCheck=0;
  async function checkMedia() {
    if (Date.now()<nextCheck || warming) return;
    nextCheck=Date.now()+60_000;
    try {
      const config=await call<{enabled:boolean}>('media_config');
      if (!config?.enabled) {mediaReady=false;return;}
      if (!mediaReady) {
        warming=true;
        void warmMedia().then(()=>{mediaReady=true;options.log('Bandeja IA: multimedia disponible.');})
          .catch(()=>{mediaReady=false;nextCheck=Date.now()+300_000;options.log('Bandeja IA: multimedia aún no disponible.');})
          .finally(()=>{warming=false;});
      }
    } catch { mediaReady=false; }
  }
  async function readMedia(task:Task,ref:NonNullable<Task['media']>[number]):Promise<Buffer> {
    const response=await fetch(options.endpoint,{method:'POST',headers:{Authorization:`Bearer ${options.token}`,'Content-Type':'application/json'},
      body:JSON.stringify({action:'media',worker_id:options.workerId,id:task.id,message_id:ref.messageId,index:ref.index}),
      signal:AbortSignal.timeout(50_000)});
    if (!response.ok || Number(response.headers.get('content-length') ?? 0)>16*1024*1024) throw new Error('Media unavailable');
    const bytes=Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length>16*1024*1024) throw new Error('Invalid media');
    return bytes;
  }
  // Independent conversations can make progress while a model turn is running.
  // Bound inference separately to keep CPU and memory use predictable.
  const maxInference = Math.max(1, Math.min(2, availableParallelism() - 1));
  let running = 0;
  const waiting: Array<() => void> = [];
  async function infer<T>(work: () => Promise<T>): Promise<T> {
    if (running >= maxInference) await new Promise<void>(resolve => waiting.push(resolve));
    else running++;
    try { return await work(); }
    finally {
      const next = waiting.shift();
      if (next) next(); else running--;
    }
  }
  async function consume() {
  while (!options.isStopping()) {
    try {
      if (!options.canProcess()) { await delay(1500 + Math.floor(Math.random() * 500)); continue; }
      void checkMedia();
      const task = await call<Task>(mediaReady ? 'claim_v2' : 'claim');
      if (!task) { await delay(1500 + Math.floor(Math.random() * 500)); continue; }
      try {
        let question=clean(task.question);
        if (mediaReady && task.media?.length) {
          const descriptions:string[]=[];
          for (const ref of task.media.slice(0,3)) {
            try {const description=await analyzeMedia(ref.kind,await readMedia(task,ref));if(description) descriptions.push(description);}
            catch {options.log('Bandeja IA: no se pudo interpretar un adjunto.');}
          }
          if (!descriptions.length && !question.trim()) {await call('fail',{id:task.id});continue;}
          question=[question,...descriptions].filter(Boolean).join('\n').slice(0,1500);
        }
        const history = Array.isArray(task.history) ? task.history.slice(-24) : [];
        const memory = history.length >= 24
          ? await call<ConversationMemoryState>('memory_read', { id: task.id }).catch(() => null)
          : null;
        const selectedModel = agentTextModel(task.model);
        const codexId = codexModelId(selectedModel);
        const started = Date.now();
        const retrievalQuestion = contextualQuestion(question, history);
        const embeddingWork = embedQuery(retrievalQuestion);
        const embedding = codexId ? await boundedEmbedding(embeddingWork) : await embeddingWork;
        const context = await call<Context>('context', { id: task.id, embedding, model: EMBEDDING_MODEL, question: retrievalQuestion });
        const contextMs = Date.now() - started;
        if (!context || options.isStopping()) continue;
        const sources = context.sources.map(s => ({ title: clean(s.title), section_path: clean(s.section_path), content: clean(s.content) }));
        const products = context.products.map(p => ({ ...p, name: clean(p.name), category: clean(p.category), description: clean(p.description) }));
        const answer = (!codexId && !context.rules?.length && retrievalQuestion === question && (sources.length || products.length) ? groundedQuickReply(question, products) : null)
          ?? await infer(async () => {
            if (codexId) {
              if (!options.generateCodex) throw new Error('El Bridge no tiene Codex habilitado para responder en la bandeja.');
              const output = await options.generateCodex({ prompt: buildAgentPrompt({ question, sources, products, history, model: selectedModel, memorySummary: memory?.summary, rules: context.rules }),
                model: codexId, effort: 'xhigh', signal: AbortSignal.timeout(120_000) });
              const safe = output.trim().replace(/<\|[^<>]{0,80}\|>/g, '').slice(0, 1000);
              return safe.length >= 2 ? safe : null;
            }
            return generateCatalogBotAnswer({ question, sources, products, history, model: selectedModel, memorySummary: memory?.summary, rules: context.rules });
          });
        options.log('Bandeja IA: contexto ' + contextMs + ' ms, generación ' + (Date.now() - started - contextMs) + ' ms.');
        if (answer && hasSupportedPrices(answer, context.products)) {
          const completed = await call<{ ok: boolean }>('complete', { id: task.id, answer });
          if (completed?.ok && memory?.autoReplyEnabled && memory.totalMessageCount >= 24
            && memory.totalMessageCount - memory.summarizedMessageCount >= 12) {
            const memoryWork = (async () => {
              const summary = await infer(() => summarizeConversationMemory({ previousSummary: memory.summary, history,
                question, answer, model: selectedModel }, { generateCodex: options.generateCodex }));
              if (!summary) throw new Error('No se pudo actualizar el resumen.');
              let stored = false;
              for (let attempt = 0; attempt < 5 && !options.isStopping(); attempt++) {
                const result = await call<{ ok: boolean; stored: boolean }>('memory_write', {
                  id: task.id, summary, through_count: memory.totalMessageCount + 1,
                });
                if (!result || !result.ok) break;
                if (result.stored) { stored = true; break; }
                if (attempt < 4) await delay(1500);
              }
              if (!stored) throw new Error('El resumen no pudo guardarse después del envío.');
            })().catch(() => options.log('Bandeja IA: el resumen se actualizará en un próximo turno.'));
            memoryJobs.add(memoryWork);
            void memoryWork.finally(() => memoryJobs.delete(memoryWork));
          }
        } else {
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
  async function trainingLoop() {
    if (!options.generateCodex) return;
    while (!options.isStopping()) {
      try {
        if (!options.canProcess()) { await delay(3000); continue; }
        const turn = await call<TrainingTurn>('training_claim');
        if (!turn) { await delay(5000); continue; }
        try {
          const output = await infer(() => options.generateCodex!({
            prompt: trainingPrompt(turn), model: 'gpt-6-luna', effort: 'xhigh', signal: AbortSignal.timeout(120_000),
          }));
          const reply = parseTrainingReply(output);
          if (!reply) throw new Error('Respuesta de entrenamiento inválida.');
          await call('training_complete', { id: turn.id, text: JSON.stringify(reply) });
        } catch {
          options.log('Bandeja IA: no se pudo preparar la enseñanza.');
          await call('training_fail', { id: turn.id }).catch(() => undefined);
        }
      } catch { await delay(5000); }
    }
  }
  await Promise.all([...Array.from({ length: 3 }, () => consume()), trainingLoop()]);
  await Promise.allSettled(Array.from(memoryJobs));
}

