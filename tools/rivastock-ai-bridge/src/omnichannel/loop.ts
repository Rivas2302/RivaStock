import { TurnTiming } from './turnTiming.ts';
import type { ProviderUsage } from './providerUsage.ts';
import { createInferenceQueue } from './inferenceQueue.ts';
import { runTeachingSimulation, SimulationStageError, type TeachingSimulation, type SimulationStage } from './simulation.ts';
import { analyzeMedia, warmMedia } from './media.ts';
import { readTeachingMediaBytes } from './teachingMedia.ts';
import { withTeachingImage } from './teachingImage.ts';
import { availableParallelism } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { EMBEDDING_MODEL, embedQuery } from '../knowledge/embed.ts';
import { codexModelId, summarizeConversationMemory } from './generate.ts';
import { type CodexGenerate } from './answerTurn.ts';
import { adaptiveAnswer, ScopeCache } from './adaptiveTurn.ts';
export { hasSupportedPrices } from './answerTurn.ts';
import { planConversation, type SemanticMemory, type SemanticPlan } from './semanticConversation.ts';
import { processCustomerIntelligence, type MemoryJob, type CustomerContext } from './customerIntelligence.ts';

import { boundedEmbedding, parseTrainingReply, trainingPrompt, type TrainingTurn } from './training.ts';
import { agentTextModel, type AgentHistoryMessage, type CatalogBotProduct, type CatalogBotSource, type CatalogBotSkill } from './types.ts';

interface Task { id: string; question: string; history?: AgentHistoryMessage[]; model?: string; media?: Array<{messageId:string;index:number;kind:string}> }
interface Context { semantic_plan?: SemanticPlan; sources: CatalogBotSource[]; products: CatalogBotProduct[]; rules?: string[]; skills?: CatalogBotSkill[]; task_state?: unknown; preferences?: Array<{key:string;value:string}>; catalog_price_identity?: boolean }
interface ConversationMemoryState { summary: string; batch: AgentHistoryMessage[]; token: string | null; semantic?: SemanticMemory | null; customer?:CustomerContext | null }
function clean(text: string): string { return (typeof text === 'string' ? text : '').replace(/<\|[^<>]{0,80}\|>/g, ' ').slice(0, 1500); }

export async function runOmnichannelLoop(options: {
  endpoint: string; token: string; workerId: string; isStopping: () => boolean; canProcess: () => boolean;
  log: (message: string) => void;
  generateCodex?: CodexGenerate;
  runtime?: { fetch?: typeof fetch; embedQuery?: typeof embedQuery; wait?: (ms: number) => Promise<unknown>;
    analyzeMedia?: typeof analyzeMedia; warmMedia?: typeof warmMedia };
}): Promise<void> {
  const request=options.runtime?.fetch ?? fetch;
  const embed=options.runtime?.embedQuery ?? embedQuery;
  const wait=options.runtime?.wait ?? delay;
  const analyze=options.runtime?.analyzeMedia ?? analyzeMedia;
  const warm=options.runtime?.warmMedia ?? warmMedia;
  async function call<T>(action: string, fields: Record<string, unknown> = {}, signal?:AbortSignal): Promise<T | null> {
    const response = await request(options.endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${options.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, worker_id: options.workerId, semantic_protocol:1, unified_protocol:2, change_protocol:1, catalog_protocol:1, destination_review_protocol:1, ...fields }), signal: signal?AbortSignal.any([signal,AbortSignal.timeout(12_000)]):AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error('No se pudo procesar el turno de la bandeja.');
    const payload = await response.json() as { data: T | null };
    return payload.data;
  }
  const memoryJobs = new Set<Promise<void>>();
  let customerMemoryInterrupt:AbortController|null=null;
  let foregroundTasks=0;
  const compacting = new Set<string>();
  let mediaReady=false, warming=false, nextCheck=0;
  async function checkMedia() {
    if (Date.now()<nextCheck || warming) return;
    nextCheck=Date.now()+60_000;
    try {
      const config=await call<{enabled:boolean}>('media_config');
      if (!config?.enabled) {mediaReady=false;return;}
      if (!mediaReady) {
        warming=true;
        void warm().then(()=>{mediaReady=true;options.log('Bandeja IA: multimedia disponible.');})
          .catch(()=>{mediaReady=false;nextCheck=Date.now()+300_000;options.log('Bandeja IA: multimedia aún no disponible.');})
          .finally(()=>{warming=false;});
      }
    } catch { mediaReady=false; }
  }
  async function readMedia(task:Task,ref:NonNullable<Task['media']>[number],signal:AbortSignal):Promise<Buffer> {
    const response=await request(options.endpoint,{method:'POST',headers:{Authorization:`Bearer ${options.token}`,'Content-Type':'application/json'},
      body:JSON.stringify({action:'media',worker_id:options.workerId,id:task.id,message_id:ref.messageId,index:ref.index}),
      signal:AbortSignal.any([signal,AbortSignal.timeout(50_000)])});
    if (!response.ok || Number(response.headers.get('content-length') ?? 0)>16*1024*1024) throw new Error('Media unavailable');
    const bytes=Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length>16*1024*1024) throw new Error('Invalid media');
    return bytes;
  }
  // Independent conversations can make progress while a model turn is running.
  // Bound inference separately to keep CPU and memory use predictable.
  const maxInference = Math.max(2, Math.min(4, availableParallelism()));
  const infer=createInferenceQueue(maxInference);
  const inferMedia=createInferenceQueue(Math.max(1,Math.min(2,availableParallelism()-1)));
  const scopeCache=new ScopeCache(options.workerId+':'+options.token);
  function scheduleCompaction(id: string, initial: ConversationMemoryState, model: ReturnType<typeof agentTextModel>) {
    if (!initial.token || !initial.batch.length || compacting.has(initial.token)) return;
    const key = initial.token;
    compacting.add(key);
    const job = (async () => {
      let state: ConversationMemoryState | null = initial;
      for (let i = 0; i < 4 && state?.token && state.batch.length && !options.isStopping(); i++) {
        let summary:string|null=null;
        for(let attempt=0;attempt<5&&!options.isStopping();attempt++){
          let interrupted=false;
          try{
            summary=await infer(queueSignal=>{
              queueSignal.addEventListener('abort',()=>{interrupted=true;},{once:true});
              return summarizeConversationMemory({
                previousSummary:state!.summary,history:[],batch:state!.batch,question:'',answer:'',model,
              },{generateCodex:options.generateCodex?request=>options.generateCodex!({...request,
                signal:AbortSignal.any([request.signal,queueSignal])}):undefined});
            },true,undefined,true);
            break;
          }catch(error){
            if(!interrupted)throw error;
            await wait(1000*(attempt+1));
          }
        }
        if (!summary) break;
        const result = await call<{stored:boolean}>('memory_v2_write', {id, token:state.token, summary});
        if (!result?.stored) break;
        state = await call<ConversationMemoryState>('memory_v2_read', {id});
      }
    })().catch(() => options.log('Bandeja IA: la compactación se reintentará en otro turno.'))
      .finally(() => { compacting.delete(key); memoryJobs.delete(job); });
    memoryJobs.add(job);
  }
  async function consume() {
  while (!options.isStopping()) {
    try {
      if (!options.canProcess()) { await wait(1500 + Math.floor(Math.random() * 500)); continue; }
      void checkMedia();
      const task = await call<Task>(mediaReady ? 'claim_v2' : 'claim');
      if (!task) { await wait(1500 + Math.floor(Math.random() * 500)); continue; }
      foregroundTasks++;
      customerMemoryInterrupt?.abort();
      const timing = new TurnTiming();
      const superseded=new AbortController();
      const timingDetails: { turn_id: string; model?: string; effort?: string; context_bytes?: number; provider_usage?: ProviderUsage; inference_calls:number } = { turn_id: task.id,inference_calls:0 };
      let checking=false;
      const check=async()=>{
        if(checking||superseded.signal.aborted)return;
        if(options.isStopping()){superseded.abort();return;}
        checking=true;
        try{
          const status=await call<{current:boolean}>('turn_current',{id:task.id},superseded.signal);
          if(status?.current===false)superseded.abort(new Error('Llegó un mensaje más reciente.'));
        }catch{/* The server also checks the version before accepting or sending. */}
        finally{checking=false;}
      };
      const timer=setInterval(()=>void check(),750);
      const generate:CodexGenerate=async request=>{
        if(!options.generateCodex)throw new Error('Luna no está disponible.');
        const queued=performance.now();
        return infer(async queueSignal=>{
          superseded.signal.throwIfAborted();
          timing.record('inference_queue',performance.now()-queued);
          timingDetails.inference_calls++;
          return timing.measure('provider',()=>options.generateCodex!({...request,
            signal:AbortSignal.any([request.signal,superseded.signal,queueSignal]),
            onUsage:usage=>{
              const total=timingDetails.provider_usage??{input_tokens:0,cached_input_tokens:0,cache_write_input_tokens:0,output_tokens:0,reasoning_output_tokens:0};
              for(const key of Object.keys(total) as Array<keyof ProviderUsage>)total[key]+=usage[key];
              timingDetails.provider_usage=total;
            },
          }));
        },false,AbortSignal.any([superseded.signal,request.signal]));
      };
      try {
        let question=(typeof task.question==='string'?task.question:'').replace(/<\|[^<>]{0,80}\|>/g,' ').slice(-6000);
        if (mediaReady && task.media?.length) {
          const descriptions:string[]=[];
          for (const ref of task.media.slice(0,3)) {
            try {const bytes=await readMedia(task,ref,superseded.signal);const description=await inferMedia(()=>analyze(ref.kind,bytes),false,superseded.signal);if(description) descriptions.push(description);}
            catch {options.log('Bandeja IA: no se pudo interpretar un adjunto.');}
          }
          if (!descriptions.length && !question.trim()) {await call('fail',{id:task.id});continue;}
          question=[question,...descriptions].filter(Boolean).join('\n').slice(-6000);
        }
        const history = Array.isArray(task.history) ? task.history.slice(-36) : [];
        const memory = await timing.measure('memory', () => call<ConversationMemoryState>('memory_v2_read', { id: task.id },superseded.signal));
        const selectedModel = agentTextModel('codex-luna');
        const codexId = codexModelId(selectedModel);
        timingDetails.model = selectedModel;
        if (codexId) timingDetails.effort = 'adaptive';
        if (!options.generateCodex) throw new Error('Luna no está disponible para interpretar la conversación.');
        const planInput={question,history,summary:memory?.summary,memory:memory?.semantic,customer:memory?.customer};
        let plan:SemanticPlan|null=null;
        try {
          plan=await timing.measure('semantic_plan',()=>planConversation(planInput,generate,{signal:superseded.signal,effort:'low'}));
        } catch {
          superseded.signal.throwIfAborted();
        }
        if(!plan || plan.confidence==='low' || !plan.complexity) {
          plan=await timing.measure('semantic_plan_escalated',()=>planConversation(planInput,generate,{signal:superseded.signal,effort:'xhigh'}));
        }

        if (!plan) throw new Error('No se pudo verificar la intención del turno.');
        const retrievalQuestion = plan.retrievalQuery;
        const embeddingWork = embed(retrievalQuestion);
        const embedding = await timing.measure('embedding', () => codexId ? boundedEmbedding(embeddingWork) : embeddingWork);
        superseded.signal.throwIfAborted();
        const context = await timing.measure('retrieval', () => call<Context>('context', { id: task.id, embedding, model: EMBEDDING_MODEL,
          question: retrievalQuestion, original_question: task.question, semantic_plan: plan },superseded.signal));
        if (!context || options.isStopping()) continue;
        if (!context.semantic_plan) throw new Error('Falta la interpretación validada del turno.');
        const effectivePlan=context.semantic_plan;
        const sources=context.sources.map(s=>({title:clean(s.title),section_path:clean(s.section_path),content:clean(s.content)}));
        const products=context.products.map(p=>({...p,name:clean(p.name),category:clean(p.category),description:clean(p.description)}));
        timingDetails.context_bytes=Buffer.byteLength(JSON.stringify({sources,products,history,rules:context.rules,
          skills:context.skills,task_state:context.task_state,memory:memory?.summary}),'utf8');
        const answer=await timing.measure('scope_and_generation',()=>adaptiveAnswer({
          question,retrievalQuestion,sources,products,history,model:selectedModel,memorySummary:memory?.summary,customerMemory:memory?.customer,
          rules:context.rules,skills:context.skills,taskState:context.task_state,preferences:context.preferences,
          semanticPlan:effectivePlan,catalogPriceIdentity:context.catalog_price_identity===true,
        },{generate,cache:scopeCache,signal:superseded.signal,persist:async indexes=>{
          const saved=await timing.measure('scope_save',()=>call<{ok:boolean}>('semantic_scope',{id:task.id,indexes},superseded.signal));
          if(!saved?.ok)throw new Error('El turno cambió antes de verificar las fuentes.');
        }}));

        if(superseded.signal.aborted)continue;
        if (answer) {
          const completed = await timing.measure('complete', () => call<{ ok: boolean }>('complete', {
            id: task.id, answer, timing:{...timing.report(),...timingDetails},
          },superseded.signal));
          if (completed?.ok && memory) scheduleCompaction(task.id, memory, selectedModel);
        } else {
          options.log('Bandeja IA: no se obtuvo una respuesta respaldada por las fuentes.');
          await call('fail', { id: task.id,timing:{...timing.report(),...timingDetails} },superseded.signal);
        }
      } catch {
        if(superseded.signal.aborted)continue;
        options.log('Bandeja IA: falló la generación de la sugerencia.');
        await call('fail', { id: task.id,timing:{...timing.report(),...timingDetails} }).catch(() => undefined);
      } finally {
        clearInterval(timer);
        foregroundTasks--;

        options.log('Bandeja IA tiempos: ' + JSON.stringify({ ...timingDetails, ...timing.report() }));
      }
    } catch {
      options.log('Bandeja IA temporalmente no disponible.');
      await wait(5000);
    }
  }
  }
  async function teachingMediaLoop() {
    while(!options.isStopping()){
      try{
        if(!options.canProcess()){await wait(3000);continue;}
        const job=await call<{id:string;kind:'audio'|'video';url:string}>('teaching_media_claim');
        if(!job){await wait(15000);continue;}
        try{
          const bytes=await readTeachingMediaBytes(job.url,options.endpoint);
          const text=await inferMedia(()=>analyze(job.kind,bytes),true);
          if(!text.trim())throw new Error('Sin texto reconocible.');
          await call('teaching_media_complete',{id:job.id,text:text.trim().slice(0,1200)});
        }catch{
          await call('teaching_media_fail',{id:job.id}).catch(()=>undefined);
          options.log('Enseñanza: no se pudo procesar el archivo privado.');
        }
      }catch{await wait(15000);}
    }
  }
  async function trainingLoop() {
    if (!options.generateCodex) return;
    while (!options.isStopping()) {
      try {
        if (!options.canProcess()) { await wait(3000); continue; }
        const turn = await call<TrainingTurn>('training_claim',{vision_protocol:1});
        if (!turn) { await wait(5000); continue; }
        try {
          const generate=(images?:Array<{id:string;path:string}>)=>infer(() => options.generateCodex!({
            prompt: trainingPrompt(turn), model: 'gpt-6-luna', effort: 'xhigh', signal: AbortSignal.timeout(120_000),images,
          }),true);
          const output=turn.image_url
            ? await withTeachingImage(turn.image_url,options.endpoint,request,generate)
            : await generate();
          const reply = parseTrainingReply(output);
          if (!reply || (reply.proposals && !turn.multiple_proposals)) throw new Error('Respuesta de entrenamiento inválida.');
          await call('training_complete', { id: turn.id, text: JSON.stringify(reply),vision_protocol:1 });
        } catch {
          options.log('Bandeja IA: no se pudo preparar la enseñanza.');
          await call('training_fail', { id: turn.id,vision_protocol:1 }).catch(() => undefined);
        }
      } catch { await wait(5000); }
    }
  }
  async function simulationLoop() {
    while (!options.isStopping()) {
      try {
        if (!options.canProcess()) { await wait(3000); continue; }
        const job = await call<TeachingSimulation>('simulation_claim');
        if (!job) { await wait(5000); continue; }
        let stage:SimulationStage='unknown';
        try {
          const result = await runTeachingSimulation(job, options.generateCodex, work => infer(work,true), async () =>
            (await call<{valid:boolean}>('simulation_check',{id:job.id}))?.valid===true);
          stage='save_failed';
          await call('simulation_complete', { id:job.id, result });
        } catch (error) {
          if(error instanceof SimulationStageError)stage=error.stage;
          options.log('Bandeja IA: prueba aislada falló en '+stage+'.');
          await call('simulation_fail', { id:job.id, failure_stage:stage }).catch(() => undefined);
        }
      } catch { await wait(5000); }
    }
  }
  async function customerMemoryLoop() {
    if (!options.generateCodex) return;
    while (!options.isStopping()) {
      try {
        if (!options.canProcess()) { await wait(5000); continue; }
        if (foregroundTasks>0) { await wait(5000); continue; }
        const job=await call<MemoryJob>('customer_memory_claim');
        if (!job) { await wait(15000); continue; }
        const fields={conversation_id:job.conversation_id,token:job.token};
        const interrupt=new AbortController();
        customerMemoryInterrupt=interrupt;
        if (foregroundTasks>0) interrupt.abort();
        try {
          const result=await infer(()=>processCustomerIntelligence(job,options.generateCodex!,interrupt.signal),true);
          await call('customer_memory_write',{...fields,result});
        } catch {
          if (interrupt.signal.aborted) {
            await call('customer_memory_defer',fields).catch(()=>undefined);
          } else {
            await call('customer_memory_fail',fields).catch(()=>undefined);
            options.log('Bandeja IA: la memoria privada se reintentará.');
          }
        } finally {
          if (customerMemoryInterrupt===interrupt) customerMemoryInterrupt=null;
        }
      } catch { await wait(15000); }
    }
  }
  await Promise.all([...Array.from({ length: 3 }, () => consume()), trainingLoop(), simulationLoop(), teachingMediaLoop(),customerMemoryLoop()]);
  await Promise.allSettled(Array.from(memoryJobs));
}


