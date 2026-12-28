import { performance } from 'node:perf_hooks';
import { createInferenceQueue } from '../src/omnichannel/inferenceQueue.ts';

const results=[];
for(const conversations of [1,5,10,25]) {
  const infer=createInferenceQueue(2);
  const samples:Array<{total:number;wait:number;provider:number}>=[];
  let retries=0;
  const cpu=process.cpuUsage(),start=performance.now();
  // The slow background job competes with live turns in the actual inference queue.
  const background=infer(()=>new Promise<void>(r=>setTimeout(r,30)),true);
  await Promise.all(Array.from({length:conversations},async(_,conversation)=>{
    for(let turn=0;turn<4;turn++) {
      const begin=performance.now();let wait=0,provider=0;
      for(let attempt=0;;attempt++) {
        const queued=performance.now();
        try {
          await infer(async()=>{
            wait+=performance.now()-queued;
            const entered=performance.now();
            await new Promise(r=>setTimeout(r,8));
            provider+=performance.now()-entered;
            if(conversation===0 && turn===1 && attempt===0)throw Error('synthetic retry');
          });
          break;
        } catch(e) {if(attempt>=1)throw e;retries++;}
      }
      samples.push({total:performance.now()-begin,wait,provider});
    }
  }));
  await background;
  const usage=process.cpuUsage(cpu);
  function percentile(field:keyof typeof samples[number],p:number) {
    const sorted=samples.map(s=>s[field]).sort((a,b)=>a-b);
    return Number(sorted[Math.ceil(sorted.length*p)-1].toFixed(2));
  }
  results.push({conversations,turns:samples.length,retries,wall_ms:Number((performance.now()-start).toFixed(2)),
    total_median_ms:percentile('total',.5),total_p95_ms:percentile('total',.95),
    wait_p95_ms:percentile('wait',.95),provider_p95_ms:percentile('provider',.95),
    cpu_ms:Number(((usage.user+usage.system)/1000).toFixed(2)),rss_mib:Math.round(process.memoryUsage().rss/1048576)});
}
console.log(JSON.stringify({scope:'Cola local con proveedor simulado de 8 ms, tarea de fondo de 30 ms y un reintento por carga. Sin red ni modelo real.',results},null,2));
