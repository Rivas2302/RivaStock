import type { CodexModelId, CodexReasoningEffort } from '../types.ts';

export interface DelegateContext {
  id:string; name:string; goal:string; model:CodexModelId; effort:CodexReasoningEffort; rules:string[]; stamp:string;
}
type Lookup=(stamp?:string)=>Promise<unknown>;
type Run=(context:DelegateContext,question:string,signal:AbortSignal)=>Promise<string>;

function contextFrom(value:unknown, id:string):DelegateContext|null {
  if(!value || typeof value!=='object')return null;
  const response=value as {ok?:unknown;data?:Partial<DelegateContext>};
  const c=response.data;
  if(response.ok!==true || !c || c.id!==id || typeof c.name!=='string' || c.name.length>80
    || typeof c.goal!=='string' || c.goal.length>1200 || !['gpt-6-luna','gpt-6.1-sol','gpt-6-astra'].includes(String(c.model))
    || !['low','medium','high','xhigh'].includes(String(c.effort)) || !Array.isArray(c.rules)
    || !c.rules.every(r=>typeof r==='string') || JSON.stringify(c.rules).length>12000
    || typeof c.stamp!=='string' || !/^[0-9a-f]{32}$/.test(c.stamp))return null;
  return c as DelegateContext;
}

// Recheck authorization after inference so a paused or edited agent cannot return stale output.
export async function runDelegation(id:string,question:string,lookup:Lookup,run:Run,signal:AbortSignal):Promise<unknown> {
  const failure={ok:false,error:'No se pudo consultar al agente autorizado.'};
  try {
    signal.throwIfAborted();
    const context=contextFrom(await lookup(),id);
    if(!context)return failure;
    const answer=await run(context,question,AbortSignal.any([signal,AbortSignal.timeout(40000)]));
    signal.throwIfAborted();
    const current=contextFrom(await lookup(context.stamp),id);
    if(!current || current.stamp!==context.stamp || !answer.trim())return failure;
    return {ok:true,data:{agente:context.name,respuesta:answer.trim().slice(0,5000)}};
  } catch {return failure;}
}
