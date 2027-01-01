import { answerTurn, type CodexGenerate } from './answerTurn.ts';
import { contextualQuestion } from './context.ts';
import type { AgentHistoryMessage, CatalogBotProduct, CatalogBotSkill } from './types.ts';

export type SimulationStage = 'context_failed'|'provider_failed'|'response_unverified'|'save_failed'|'cancelled'|'unknown';
export class SimulationStageError extends Error {
  constructor(readonly stage:SimulationStage) {
    super(stage==='response_unverified'?'No se obtuvo una respuesta respaldada.':'No se pudo completar la prueba aislada.');
  }
}

export interface TeachingSimulation {
  id: string; questions: string[]; current_rules: string[]; candidate_rules: string[]; model: string;
  response_profile?:{mode?:string;instructions?:string;revision?:number};
  regression_replay?:boolean;
  change_protocol?:number; candidate_model?:string; candidate_skills_by_turn?:CatalogBotSkill[][];
  simulation_destination?:string;
  skills_by_turn?: CatalogBotSkill[][];
}
type Fixture = CatalogBotProduct & { id: string };
const fixtures: Fixture[] = [
  {id:'aur-1',name:'Auricular S20 Rosa',category:'auriculares',description:'Bluetooth, rosa',availability:'in_stock',price:21900},
  {id:'aur-2',name:'Auricular S20 Azul',category:'auriculares',description:'Bluetooth, azul',availability:'in_stock',price:25900},
  {id:'aur-3',name:'Auricular T10 Negro',category:'auriculares',description:'Bluetooth, negro',availability:'in_stock',price:28900},
  {id:'aur-4',name:'Auricular X90',category:'auriculares',description:'Bluetooth',availability:'in_stock',price:38900},
  {id:'par-1',name:'Parlante GTS 3',category:'parlantes',description:'Bluetooth',availability:'in_stock',price:23500},
  {id:'par-2',name:'Parlante Mini 2',category:'parlantes',description:'Bluetooth',availability:'out_of_stock',price:19000},
  {id:'joy-1',name:'Joystick PS3 Negro',category:'joysticks',description:'Inalámbrico, negro',availability:'in_stock',price:12480},
  {id:'per-1',name:'Perfume 9PM Night Out',category:'perfumes',description:'Perfume',availability:'in_stock',price:28000},
  {id:'tec-1',name:'P9 Pro Max',category:'tecnologia',description:'Producto de prueba',availability:'in_stock',price:24000},
];
// Use the production price-reference protocol for the simulated catalog too.
// Keep the existing fixture aliases in evidence and regression records.
function catalogFixtureId(alias:string):string {
  const index=fixtures.findIndex(product=>product.id===alias);
  if(index<0)throw new Error('Unknown simulation fixture');
  return '00000000-0000-4000-8000-'+String(index+1).padStart(12,'0');
}
const norm = (s:string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function category(s:string): string | null {
  const text=norm(s);
  return /auricular|audifono|s20|t10|x90/.test(text)?'auriculares':/parlante|altavoz|gts/.test(text)?'parlantes':
    /joystick|control|ps3/.test(text)?'joysticks':/perfume|9pm/.test(text)?'perfumes':
    /\bp9\b/.test(text)?'tecnologia':null;
}
function budget(s:string): number | null {
  const match=norm(s).match(/(?:hasta|presupuesto(?: de)?|menos de|maximo)\s*\$?\s*(\d[\d.,]*)/);
  if (!match) return null;
  const n=Number(match[1].replace(/[.,]/g,''));
  return Number.isFinite(n)?n:null;
}
// A fixed, synthetic catalog keeps the comparison isolated from live stock and contacts.
export function selectSimulationProducts(question:string, previousQuestions:string[], shown:string[], lastShown=shown): Fixture[] {
  let kind=category(question), max=budget(question);
  const modelCode=(s:string)=>norm(s).match(/\b(?:[a-z]{1,5}\d{1,4}|\d{1,3}[a-z]{1,5})\b/)?.[0]??null;
  let model=modelCode(question);
  const continuation=/\b(mas|otros|otras|otro|otra|siguiente|ese|esa|el|la)\b/.test(norm(question)) && !kind;
  const more=/\b(mas|otros|otras|otro|otra|siguiente)\b/.test(norm(question));
  const ordinal=norm(question).match(/\b(primero|primera|segundo|segunda|tercero|tercera|ultimo|ultima)\b/);
  if(ordinal) {
    const index=/primer/.test(ordinal[1])?0:/segund/.test(ordinal[1])?1:/tercer/.test(ordinal[1])?2:lastShown.length-1;
    const selected=fixtures.find(p=>p.id===lastShown[index]);
    if(!selected)return [];
    const color=norm(question).match(/\b(azul|rosa|negro|verde|blanco|rojo)\b/)?.[0];
    if(!color)return selected.availability==='in_stock'?[selected]:[];
    const base=norm(selected.name).replace(/\b(azul|rosa|negro|verde|blanco|rojo)\b/g,'').trim();
    return fixtures.filter(p=>p.availability==='in_stock' && norm(p.name).includes(base) && norm(p.name).includes(color));
  }
  for (const prior of continuation || more ? [...previousQuestions].reverse() : []) {
    const priorKind=category(prior);
    if (kind && priorKind && priorKind!==kind) break;
    kind??=priorKind; max??=budget(prior);
    if (continuation) model??=modelCode(prior);
  }
  if (!kind) return [];
  return fixtures.filter(p=>p.category===kind && p.availability==='in_stock' && (!model || norm(p.name).includes(model)) && (max===null || p.price!<=max)
    && (!more || !shown.includes(p.id)));
}

export async function runTeachingSimulation(job:TeachingSimulation, generateCodex?:CodexGenerate,
  runInference?:<T>(work:()=>Promise<T>)=>Promise<T>, isValid?:()=>Promise<boolean>) {
  const cancelled=new AbortController();
  const deadline=AbortSignal.any([AbortSignal.timeout(600_000),cancelled.signal]);
  let checking=false;
  const check=async()=>{
    if (!isValid || checking) return;
    checking=true;
    try { if (!await isValid()) cancelled.abort(new Error('La prueba fue cancelada o cambió.')); }
    catch { cancelled.abort(new Error('No se pudo verificar la prueba.')); }
    finally {checking=false;}
  };
  await check();
  deadline.throwIfAborted();
  const timer=isValid?setInterval(()=>void check(),5000):null;
  timer?.unref();
  const boundedGenerate:CodexGenerate|undefined=generateCodex ? async request=>{
    try {return await generateCodex({...request,signal:AbortSignal.any([request.signal,deadline])});}
    catch {throw new SimulationStageError(deadline.aborted?'cancelled':'provider_failed');}
  } : undefined;
  async function branch(rules:string[], candidate=false) {
    const history:AgentHistoryMessage[]=[];
    const previous:string[]=[]; const shown:string[]=[]; let lastShown:string[]=[];
    const turns:Array<{question:string;answer:string;selected_ids:string[];shown_ids:string[]}>=[];
    for (const [index,question] of job.questions.entries()) {
      deadline.throwIfAborted();
      let products:ReturnType<typeof selectSimulationProducts>, retrievalQuestion:string;
      try {
        products=selectSimulationProducts(question,previous,shown,lastShown);
        retrievalQuestion=contextualQuestion(question,history);
      } catch {throw new SimulationStageError('context_failed');}
      const answer=await answerTurn({question,retrievalQuestion,history,sources:[],
        products:products.map(product=>({...product,id:catalogFixtureId(product.id)})),catalogPriceIdentity:true,
        model:candidate ? job.candidate_model??job.model : job.model,rules,forceGeneration:job.change_protocol===1 || !!job.response_profile?.mode,
        taskState:job.response_profile?.mode?{response_profile:job.response_profile}:undefined,
        destination:job.simulation_destination,
        skills:(candidate ? job.candidate_skills_by_turn : undefined)?.[index]??job.skills_by_turn?.[index]??[],
        generateCodex:boundedGenerate,runInference});
      if (!answer) throw new SimulationStageError('response_unverified');
      const normalizedAnswer=norm(answer);
      const shownIds=products.map(p=>({id:p.id,index:normalizedAnswer.indexOf(norm(p.name))}))
        .filter(p=>p.index>=0).sort((a,b)=>a.index-b.index).map(p=>p.id);
      turns.push({question,answer,selected_ids:products.map(p=>p.id),shown_ids:shownIds});
      shown.push(...shownIds);
      if(shownIds.length)lastShown=shownIds;
      previous.push(question);
      history.push({role:'customer',text:question},{role:'assistant',text:answer});
    }
    return turns;
  }
  // Independent histories prevent the candidate from influencing the baseline.
  try {
    const current=job.regression_replay?[]:await branch(job.current_rules);
    const candidate=await branch(job.candidate_rules,true);
    deadline.throwIfAborted();
    return {fixture:'catalogo_sintetico_v1',current,candidate,...(job.change_protocol===1?{change_protocol:1}:{}),
      ...(job.simulation_destination?{destination_review_protocol:1,simulation_destination:job.simulation_destination}:{})};
  } finally { if(timer)clearInterval(timer); }
}
