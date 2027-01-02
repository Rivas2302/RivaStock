import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptiveAnswer, adaptiveEffort, ScopeCache } from '../src/omnichannel/adaptiveTurn.ts';
import { createInferenceQueue } from '../src/omnichannel/inferenceQueue.ts';
import type { SemanticPlan } from '../src/omnichannel/semanticConversation.ts';
import type { CodexGenerate } from '../src/omnichannel/answerTurn.ts';

const plan:SemanticPlan={intent:'information',audience:'retail',audienceQuote:'',productQuery:'',productQuote:'',
  reference:'none',selected:false,locality:'',localityQuote:'',retrievalQuery:'horario atención',
  complexity:'simple',confidence:'high'};
const source={title:'Horarios',section_path:'Atención',content:'Atendemos de lunes a viernes.'};
const turn={question:'¿Qué días atienden?',retrievalQuestion:'horario atención',history:[],sources:[source],
  products:[],rules:[],skills:[],model:'codex-luna',semanticPlan:plan};
const scope={sources:[{index:0,scope:'shared',relevant:true}],rules:[],skills:[]};

test('effort follows semantic complexity and defaults to deep reasoning',()=>{
  assert.equal(adaptiveEffort(plan),'low');
  assert.equal(adaptiveEffort({...plan,complexity:'standard'}),'medium');
  assert.equal(adaptiveEffort({...plan,complexity:'complex'}),'xhigh');
  assert.equal(adaptiveEffort({...plan,confidence:'low'}),'xhigh');
  assert.equal(adaptiveEffort({...plan,complexity:undefined}),'xhigh');
});

test('combined scope and answer uses one inference, cached scope still generates a fresh answer',async()=>{
  const cache=new ScopeCache('tenant-a');
  const saved:unknown[]=[]; const calls:string[]=[];
  const generate:CodexGenerate=async request=>{
    calls.push(request.prompt);
    return request.prompt.includes('MODO DE SALIDA ESTRUCTURADA')
      ? JSON.stringify({scope,answer:'Atendemos de lunes a viernes.'})
      : 'Atendemos de lunes a viernes.';
  };
  const options={generate,cache,signal:AbortSignal.timeout(5000),persist:async(x:unknown)=>{saved.push(x);}};
  assert.equal(await adaptiveAnswer(turn,options),'Atendemos de lunes a viernes.');
  assert.equal(await adaptiveAnswer(turn,options),'Atendemos de lunes a viernes.');
  assert.equal(calls.length,2);
  assert.equal(saved.length,2);
  assert.ok(!calls[1].includes('MODO DE SALIDA ESTRUCTURADA'));
  await adaptiveAnswer({...turn,sources:[{...source,content:'Atendemos los sábados.'}]},options);
  assert.ok(calls[2].includes('MODO DE SALIDA ESTRUCTURADA'));
});

test('excluded wholesale sources discard the combined answer and regenerate from the allowed subset',async()=>{
  const calls:string[]=[];const saved:unknown[]=[];
  const generate:CodexGenerate=async request=>{
    calls.push(request.prompt);
    return calls.length===1
      ? JSON.stringify({scope:{sources:[{index:0,scope:'shared',relevant:true},{index:1,scope:'wholesale',relevant:true}],rules:[],skills:[]},
          answer:'Respuesta contaminada por mayoristas.'})
      : 'Atendemos de lunes a viernes.';
  };
  const result=await adaptiveAnswer({...turn,sources:[source,{title:'Mayoristas',section_path:'Mayorista',content:'Solo mayoristas: mínimo 20.'}]},
    {generate,cache:new ScopeCache('tenant-a'),signal:AbortSignal.timeout(5000),persist:async x=>{saved.push(x);}});
  assert.equal(result,'Atendemos de lunes a viernes.');
  assert.equal(calls.length,2);
  assert.ok(!calls[1].includes('Solo mayoristas: mínimo 20.'));
  assert.deepEqual(saved,[{sourceIndexes:[0],ruleIndexes:[],skillIndexes:[]}]);
});

test('cache keys isolate tenants, changes, expiration and mutation',()=>{
  let now=0;
  const a=new ScopeCache('a',()=>now,100,2),b=new ScopeCache('b',()=>now,100,2);
  const input={question:turn.question,plan,sources:[source],rules:[],skills:[]};
  const key=a.key(input);
  const indexes={sourceIndexes:[0],ruleIndexes:[],skillIndexes:[]};
  a.put(key,indexes);indexes.sourceIndexes.length=0;
  assert.deepEqual(a.get(key)?.sourceIndexes,[0]);
  assert.notEqual(key,b.key(input));
  assert.notEqual(key,a.key({...input,rules:['Enseñanza nueva']}));
  now=100;assert.equal(a.get(key),null);
});

test('queued cancellation and background preemption preserve foreground capacity',async()=>{
  const infer=createInferenceQueue(1);
  let backgroundStarted!:()=>void;
  const started=new Promise<void>(r=>{backgroundStarted=r;});
  const background=infer(signal=>new Promise<void>((_,reject)=>{
    backgroundStarted();signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }),true,undefined,true).catch(()=> 'interrupted');
  await started;
  const controller=new AbortController();
  const pending=infer(async()=> 'obsolete',false,controller.signal).catch(()=> 'cancelled');
  controller.abort();
  const foreground=await infer(async()=> 'ready');
  assert.equal(await background,'interrupted');
  assert.equal(await pending,'cancelled');
  assert.equal(foreground,'ready');
});

test('cancelled turns cannot persist or generate',async()=>{
  const controller=new AbortController();controller.abort();
  let saved=false;
  await assert.rejects(adaptiveAnswer(turn,{cache:new ScopeCache('a'),signal:controller.signal,
    generate:async()=>{throw new Error('must not run');},persist:async()=>{saved=true;}}));
  assert.equal(saved,false);
});
