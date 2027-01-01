import { createHash } from 'node:crypto';
import { answerTurn, type CodexGenerate } from './answerTurn.ts';
import { parseCompactScope, parseScope, scopeConversation, type ScopedContext, type SemanticPlan } from './semanticConversation.ts';
import type { CatalogBotSkill, CatalogBotSource } from './types.ts';

type Indexes = Pick<ScopedContext,'sourceIndexes'|'ruleIndexes'|'skillIndexes'>;
type Candidates = { sources:CatalogBotSource[]; rules:string[]; skills:CatalogBotSkill[] };
type Turn = Parameters<typeof answerTurn>[0] & { semanticPlan:SemanticPlan };

export function adaptiveEffort(plan:SemanticPlan):'low'|'medium'|'xhigh' {
  if(plan.confidence!=='high' || !plan.complexity || plan.complexity==='complex')return 'xhigh';
  return plan.complexity==='simple'?'low':'medium';
}

// Cache decisions only. Prices, stock and source content are fetched afresh.
// The complete candidate content and tenant namespace participate in the key.
export class ScopeCache {
  private entries=new Map<string,{at:number; indexes:Indexes}>();
  constructor(private readonly namespace:string,private readonly now:()=>number=Date.now,
    private readonly ttl=300_000,private readonly capacity=128) {}
  key(input:{question:string;plan:SemanticPlan}&Candidates):string {
    return createHash('sha256').update(JSON.stringify([this.namespace,input])).digest('hex');
  }
  get(key:string):Indexes|null {
    const entry=this.entries.get(key);
    if(!entry)return null;
    if(this.now()-entry.at>=this.ttl){this.entries.delete(key);return null;}
    this.entries.delete(key);this.entries.set(key,entry);
    return structuredClone(entry.indexes);
  }
  put(key:string,indexes:Indexes):void {
    this.entries.delete(key);
    if(this.entries.size>=this.capacity)this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key,{at:this.now(),indexes:structuredClone(indexes)});
  }
}

function subset(input:Candidates,indexes:Indexes):Candidates {
  return {sources:indexes.sourceIndexes.map(i=>input.sources[i]),rules:indexes.ruleIndexes.map(i=>input.rules[i]),
    skills:indexes.skillIndexes.map(i=>input.skills[i])};
}
function complete(indexes:Indexes,input:Candidates):boolean {
  return indexes.sourceIndexes.length===input.sources.length && indexes.ruleIndexes.length===input.rules.length
    && indexes.skillIndexes.length===input.skills.length;
}
function parseCombined(text:string,input:Candidates,plan:SemanticPlan):{indexes:Indexes;answer:string}|null {
  try {
    const value=JSON.parse(text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'')) as {scope?:unknown;answer?:unknown};
    if(!value || typeof value!=='object' || typeof value.answer!=='string')return null;
    const counts={sources:input.sources.length,rules:input.rules.length,skills:input.skills.length};
    const scope=JSON.stringify(value.scope);
    const indexes=parseCompactScope(scope,counts,plan.audience)??parseScope(scope,counts,plan.audience);
    return indexes?{indexes,answer:value.answer}:null;
  } catch {return null;}
}
class CombinedInvalid extends Error {}

export async function adaptiveAnswer(input:Turn, options:{
  generate:CodexGenerate; cache:ScopeCache; signal:AbortSignal;
  persist:(indexes:Indexes)=>Promise<void>;
}):Promise<string|null> {
  const candidates={sources:input.sources,rules:input.rules??[],skills:input.skills??[]};
  const scopeInput={question:input.question,plan:input.semanticPlan,...candidates};
  const key=options.cache.key(scopeInput);
  const effort=adaptiveEffort(input.semanticPlan);
  const save=async(indexes:Indexes)=>{options.signal.throwIfAborted();await options.persist(indexes);options.signal.throwIfAborted();};
  const runAnswer=(selected:Candidates,generate:CodexGenerate=options.generate)=>answerTurn({
    ...input,...selected,effort,signal:options.signal,generateCodex:generate,
  });
  let indexes=options.cache.get(key);
  if(indexes) {
    await save(indexes);
    return runAnswer(subset(candidates,indexes));
  }
  if(!candidates.sources.length&&!candidates.rules.length&&!candidates.skills.length) {
    indexes={sourceIndexes:[],ruleIndexes:[],skillIndexes:[]};
    await save(indexes);
    return runAnswer(candidates);
  }
  // Combine only when every candidate is relevant. If any source is excluded,
  // discard the generated answer and regenerate using the verified subset.
  const size=JSON.stringify(candidates).length;
  if(size<=12_000 && candidates.sources.length<=3 && candidates.skills.length<=3 && candidates.rules.length<=8) {
    let combinedIndexes:Indexes|null=null;
    const combined:CodexGenerate=async request=>{
      const prompt=request.prompt+'\n\nMODO DE SALIDA ESTRUCTURADA. Clasificá cada fuente comercial por alcance y pertinencia para este turno. '+
        'scope debe contener sources, rules y skills, con una tupla [índice,alcance,pertinente] por cada elemento de CANDIDATOS. '+
        'alcance es r (minorista), w (mayorista), s (ambas) o u (ambiguo) y pertinente es 1 o 0. No uses datos excluidos ni de alcance desconocido. '+
        'Devolvé exclusivamente JSON con scope y answer (el mensaje final como cadena, con sus marcadores de producto). '+
        'CANDIDATOS: '+JSON.stringify(candidates);
      const result=await options.generate({...request,prompt});
      const parsed=parseCombined(result,candidates,input.semanticPlan);
      if(!parsed)throw new CombinedInvalid();
      combinedIndexes=parsed.indexes;
      if(!complete(parsed.indexes,candidates))throw new CombinedInvalid();
      return parsed.answer;
    };
    let answer:string|null=null;
    try {answer=await runAnswer(candidates,combined);} catch(error) {
      if(!(error instanceof CombinedInvalid))throw error;
    }
    if(combinedIndexes) {
      indexes=combinedIndexes;
      options.cache.put(key,indexes);
      await save(indexes);
      if(complete(indexes,candidates))return answer;
      return runAnswer(subset(candidates,indexes));
    }
  }
  const scoped=await scopeConversation(scopeInput,options.generate,{signal:options.signal});
  if(!scoped)return null;
  indexes={sourceIndexes:scoped.sourceIndexes,ruleIndexes:scoped.ruleIndexes,skillIndexes:scoped.skillIndexes};
  options.cache.put(key,indexes);
  await save(indexes);
  return runAnswer(subset(candidates,indexes));
}
