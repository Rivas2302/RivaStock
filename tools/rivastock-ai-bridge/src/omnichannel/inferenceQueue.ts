// Foreground work can interrupt explicitly preemptible background inference.
export function createInferenceQueue(limit:number) {
  if(!Number.isSafeInteger(limit)||limit<1)throw new Error('Límite de inferencia inválido.');
  type Job = { low:boolean; preemptible:boolean; controller:AbortController; start:()=>void };
  const waiting:Job[]=[], active=new Set<Job>();
  function drain() {
    while(active.size<limit && waiting.length) {
      const foreground=waiting.findIndex(j=>!j.low);
      const index=foreground>=0?foreground:0;
      const job=waiting[index];
      // Keep one slot available for interactive work when possible.
      if(job.low && job.preemptible && limit>1 && active.size>=limit-1)return;
      waiting.splice(index,1);
      active.add(job);
      job.start();
    }
  }
  return function infer<T>(work:(signal:AbortSignal)=>Promise<T>,lowPriority=false,signal?:AbortSignal,preemptible=false):Promise<T> {
    if(signal?.aborted)return Promise.reject(signal.reason);
    if(!lowPriority)for(const job of active)if(job.preemptible)job.controller.abort(new Error('Inferencia en segundo plano interrumpida.'));
    return new Promise<T>((resolve,reject)=>{
      const controller=new AbortController();
      const abort=()=>controller.abort(signal?.reason);
      signal?.addEventListener('abort',abort,{once:true});
      const job:Job={low:lowPriority,preemptible,controller,start:()=>{
        let result:Promise<T>;
        try{controller.signal.throwIfAborted();result=Promise.resolve(work(controller.signal));}
        catch(error){result=Promise.reject(error);}
        result
          .then(resolve,reject).finally(()=>{
            signal?.removeEventListener('abort',abort);
            active.delete(job);
            drain();
          });
      }};
      const cancelWaiting=()=>{
        const i=waiting.indexOf(job);
        if(i<0)return;
        waiting.splice(i,1);
        signal?.removeEventListener('abort',abort);
        reject(controller.signal.reason);
        drain();
      };
      controller.signal.addEventListener('abort',cancelWaiting,{once:true});
      waiting.push(job);
      drain();
    });
  };
}
