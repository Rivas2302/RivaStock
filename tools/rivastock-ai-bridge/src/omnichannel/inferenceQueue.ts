// Limit concurrent inference while allowing foreground turns to precede background work.
export function createInferenceQueue(limit:number) {
  if(!Number.isSafeInteger(limit) || limit<1)throw new Error('Límite de inferencia inválido.');
  let running=0;
  const foreground:Array<()=>void>=[],background:Array<()=>void>=[];
  return async function infer<T>(work:()=>Promise<T>,lowPriority=false):Promise<T> {
    if(running>=limit)await new Promise<void>(resolve=>(lowPriority?background:foreground).push(resolve));
    else running++;
    try{return await work();}
    finally {
      const next=foreground.shift()??background.shift();
      if(next)next();else running--;
    }
  };
}
