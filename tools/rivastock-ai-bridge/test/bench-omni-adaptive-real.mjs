import { createLunaRunner, failureCategory } from './omni-luna-preflight.mjs';
import { planConversation, scopeConversation } from '../src/omnichannel/semanticConversation.ts';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';
import { adaptiveAnswer, ScopeCache } from '../src/omnichannel/adaptiveTurn.ts';

// Real model, synthetic business data and transport. No messages are sent.
if(!process.argv.includes('--real')) {
  console.error('Usá --real para autorizar las consultas al proveedor.');
  process.exit(2);
}
const product={id:'41111111-1111-4111-8111-111111111111',name:'Auricular S20 Rosa',
  category:'Auriculares',description:'Bluetooth, color rosa',availability:'in_stock',price:21900,
  imageUrl:'https://example.invalid/s20.jpg'};
const source={title:'Atención',section_path:'Entregas',content:'El retiro se coordina con el comercio.'};
const cases=[
  {id:'simple',question:'¿Cuánto sale el Auricular S20 Rosa?',products:[product],sources:[],rules:[],history:[],expect:/21[.,]900/},
  {id:'delivery',question:'¿Qué vale el envío?',products:[product],sources:[source],rules:[],
    history:[{role:'customer',text:'Quiero el Auricular S20 Rosa'},{role:'assistant',text:'Está disponible.'}],expect:/localidad|ciudad|d[oó]nde|zona/i},
  {id:'photo',question:'¿Me pasás una foto del Auricular S20 Rosa?',products:[product],sources:[],rules:[],
    history:[],expect:/foto|imagen|21[.,]900/i},
  {id:'long',question:'Dale, ¿y cuánto sale ese?',products:[product],sources:[source],rules:[],
    history:Array.from({length:36},(_,i)=>({role:i%2?'assistant':'customer',
      text:i===34?'Me interesa el Auricular S20 Rosa':i===35?'¿Querés consultar el precio?':'Consulta anterior sobre la compra.'})),
    expect:/21[.,]900/},
  {id:'scope',question:'¿Cómo retiro mi compra minorista?',products:[],sources:[source,
    {title:'Mayoristas',section_path:'Mayoristas',content:'El mínimo mayorista es de 20 unidades.'}],
    rules:['La venta mayorista requiere un mínimo de 20 unidades.'],history:[],expect:/retiro|retirar|coordina/i},
];
const percentile=(values,p)=>[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.ceil(values.length*p)-1)];
let runner;
try {
  runner=await createLunaRunner();
  await runner.generate({prompt:'Respondé con OK.',signal:AbortSignal.timeout(30000)});
  const cache=new ScopeCache('synthetic-benchmark');
  async function runCase(item,mode) {
    const start=performance.now();let calls=0,inputTokens=0,outputTokens=0;
    const generate=async request=>runner.generate({...request,onUsage:usage=>{
      inputTokens+=Number(usage?.input_tokens)||0;outputTokens+=Number(usage?.output_tokens)||0;
    },signal:request.signal});
    const counted=async request=>{calls++;return generate(request);};
    const signal=AbortSignal.timeout(240000);
    let plan=null;
    try { plan=await planConversation(item,counted,{signal,effort:mode==='before'?'xhigh':'low'}); }
    catch(error) { signal.throwIfAborted(); if(mode==='before')throw error; }
    if(mode==='after'&&(!plan||plan.confidence==='low'||!plan.complexity))
      plan=await planConversation(item,counted,{signal,effort:'xhigh'});
    if(!plan)throw new Error('invalid_semantic_plan');
    const input={...item,model:'codex-luna',retrievalQuestion:plan.retrievalQuery,semanticPlan:plan,catalogPriceIdentity:true};
    let answer;
    if(mode==='before') {
      const baselineGenerate=request=>counted({...request,effort:'xhigh'});
      const scoped=await scopeConversation({question:item.question,plan,sources:item.sources,rules:item.rules,skills:[]},baselineGenerate,{signal});
      if(!scoped)throw new Error('invalid_scope');
      answer=await answerTurn({...input,...scoped,generateCodex:counted,signal,effort:'xhigh'});
    } else {
      answer=await adaptiveAnswer(input,{generate:counted,cache,signal,persist:async()=>{}});
    }
    return {id:item.id,ms:Math.round(performance.now()-start),calls,inputTokens,outputTokens,
      quality:!!answer&&item.expect.test(answer)};
  }
  const results={before:[],after:[]};
  for(const mode of ['before','after']) {
    for(const item of cases)results[mode].push(await runCase(item,mode));
    // Separate conversations execute concurrently.
    const concurrent=await Promise.all(cases.slice(0,3).map(item=>runCase(item,mode)));
    results[mode].push(...concurrent.map(r=>({...r,id:'concurrent-'+r.id})));
  }
  for(const mode of ['before','after']) {
    const rows=results[mode],times=rows.map(r=>r.ms);
    console.log(JSON.stringify({mode,environment:'real_luna_synthetic_transport',p50_ms:percentile(times,.5),
      p95_ms:percentile(times,.95),quality_pass:rows.filter(r=>r.quality).length,total:rows.length,rows}));
  }
  if([...results.before,...results.after].some(r=>!r.quality))process.exitCode=1;
} catch(error) {
  console.log(JSON.stringify({status:'blocked',category:failureCategory(error)}));
  process.exitCode=1;
} finally {await runner?.close();}
