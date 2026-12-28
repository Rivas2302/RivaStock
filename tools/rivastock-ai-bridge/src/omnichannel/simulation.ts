import { answerTurn, type CodexGenerate } from './answerTurn.ts';
import { contextualQuestion } from './context.ts';
import type { AgentHistoryMessage, CatalogBotProduct, CatalogBotSkill } from './types.ts';

export interface TeachingSimulation {
  id: string; questions: string[]; current_rules: string[]; candidate_rules: string[]; model: string;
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
];
const norm = (s:string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function category(s:string): string | null {
  const text=norm(s);
  return /auricular|audifono|s20|t10|x90/.test(text)?'auriculares':/parlante|altavoz|gts/.test(text)?'parlantes':null;
}
function budget(s:string): number | null {
  const match=norm(s).match(/(?:hasta|presupuesto(?: de)?|menos de|maximo)\s*\$?\s*(\d[\d.,]*)/);
  if (!match) return null;
  const n=Number(match[1].replace(/[.,]/g,''));
  return Number.isFinite(n)?n:null;
}
// A fixed, synthetic catalog keeps the comparison isolated from live stock and contacts.
export function selectSimulationProducts(question:string, previousQuestions:string[], shown:string[]): Fixture[] {
  let kind=category(question), max=budget(question);
  const modelCode=(s:string)=>norm(s).match(/\b[a-z]{1,5}\d{1,4}\b/)?.[0]??null;
  let model=modelCode(question);
  const continuation=/\b(mas|otros|otras|otro|otra|siguiente)\b/.test(norm(question));
  for (const prior of [...previousQuestions].reverse()) {
    const priorKind=category(prior);
    if (kind && priorKind && priorKind!==kind) break;
    kind??=priorKind; max??=budget(prior);
    if (continuation) model??=modelCode(prior);
  }
  if (!kind) return [];
  const more=/\b(mas|otros|otras|otro|otra|siguiente)\b/.test(norm(question));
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
  const boundedGenerate:CodexGenerate|undefined=generateCodex ? request=>generateCodex({...request,signal:AbortSignal.any([request.signal,deadline])}) : undefined;
  async function branch(rules:string[]) {
    const history:AgentHistoryMessage[]=[];
    const previous:string[]=[]; const shown:string[]=[];
    const turns:Array<{question:string;answer:string;selected_ids:string[];shown_ids:string[]}>=[];
    for (const [index,question] of job.questions.entries()) {
      deadline.throwIfAborted();
      const products=selectSimulationProducts(question,previous,shown);
      const retrievalQuestion=contextualQuestion(question,history);
      const answer=await answerTurn({question,retrievalQuestion,history,sources:[],products,
        model:job.model,rules,skills:job.skills_by_turn?.[index]??[],generateCodex:boundedGenerate,runInference});
      if (!answer) throw new Error('No se obtuvo una respuesta respaldada.');
      const shownIds=products.filter(p=>norm(answer).includes(norm(p.name))).map(p=>p.id);
      turns.push({question,answer,selected_ids:products.map(p=>p.id),shown_ids:shownIds});
      shown.push(...shownIds);
      previous.push(question);
      history.push({role:'customer',text:question},{role:'assistant',text:answer});
    }
    return turns;
  }
  // Independent histories prevent the candidate from influencing the baseline.
  try {
    const current=await branch(job.current_rules);
    const candidate=await branch(job.candidate_rules);
    deadline.throwIfAborted();
    return {fixture:'catalogo_sintetico_v1',current,candidate};
  } finally { if(timer)clearInterval(timer); }
}
