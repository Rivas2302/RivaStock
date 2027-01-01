import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { semanticTestProvider } from './semantic-test-provider.ts';
import { runOmnichannelLoop } from '../src/omnichannel/loop.ts';

test('worker completes catalog-grounded answers and fails crossed variant references', async () => {
  const white='41111111-1111-4111-8111-111111111111';
  const black='42222222-2222-4222-8222-222222222222';
  const group='51111111-1111-4111-8111-111111111111';
  const products=[
    {id:white,name:'Pava Eléctrica Blanca',price:34500,category:'Hogar',description:'',availability:'in_stock',
      variant:{groupId:group,name:'Pava Eléctrica',attribute:'Color',value:'Blanca'}},
    {id:black,name:'Pava Eléctrica Negra',price:41200,category:'Hogar',description:'',availability:'in_stock',
      variant:{groupId:group,name:'Pava Eléctrica',attribute:'Color',value:'Negra'}},
  ];
  const tasks=[
    {id:'correct',question:'Precio de la pava blanca',model:'codex-luna',history:[]},
    {id:'crossed',question:'Precio cruzado',model:'codex-luna',history:[]},
  ];
  const completed:Array<{action:string;id:string;answer?:string}>=[];
  const unexpected:string[]=[];
  const logs:string[]=[];
  const transport:typeof fetch=async (_url,init)=>{
    const body=JSON.parse(String(init?.body)) as Record<string,unknown>;
    if(body.catalog_protocol!==1) unexpected.push('missing catalog protocol');
    let data:unknown=null;
    switch(body.action) {
      case 'claim': data=tasks.shift()??null; break;
      case 'context': data={sources:[],products,catalog_price_identity:true,semantic_plan:body.semantic_plan}; break;
      case 'semantic_scope': data={ok:true}; break;
      case 'media_config': data={enabled:false}; break;
      case 'memory_v2_read': case 'training_claim': case 'simulation_claim': case 'teaching_media_claim': break;
      case 'complete': case 'fail':
        completed.push({action:String(body.action),id:String(body.id),
          ...(typeof body.answer==='string'?{answer:body.answer}:{})});
        data={ok:true}; break;
      default: unexpected.push(String(body.action));
    }
    return Response.json({data});
  };
  const deadline=Date.now()+5000;
  await runOmnichannelLoop({
    endpoint:'https://local.invalid',token:'test',workerId:'test',
    isStopping:()=>completed.length===2||Date.now()>deadline,canProcess:()=>true,log:line=>logs.push(line),
    runtime:{fetch:transport,embedQuery:async()=>Array(384).fill(0),wait:()=>wait(5)},
    generateCodex:semanticTestProvider(async ({prompt,onUsage})=>{
      onUsage?.({input_tokens:120,cached_input_tokens:30,cache_write_input_tokens:5,output_tokens:24,reasoning_output_tokens:12});
      return JSON.stringify({message:
        (prompt.includes('PREGUNTA ACTUAL: Precio cruzado')?'La Pava Eléctrica Blanca sale ':'')+'[[PRODUCTO:'+(prompt.includes('PREGUNTA ACTUAL: Precio cruzado')?black:white)+']]'});
    }),
  });
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(completed.sort((a,b)=>a.id.localeCompare(b.id)),[
    {action:'complete',id:'correct',answer:'Pava Eléctrica Blanca · $34.500'},
    {action:'fail',id:'crossed'},
  ]);
  const timings=logs.filter(line=>line.startsWith('Bandeja IA tiempos: ')).map(line=>JSON.parse(line.slice('Bandeja IA tiempos: '.length)) as Record<string,unknown>);
  assert.equal(timings.length,2);
  for(const entry of timings){
    assert.equal(entry.model,'codex-luna');
    assert.equal(entry.effort,'adaptive');
    assert.equal(typeof entry.context_bytes,'number');
    assert.equal(typeof (entry.stages_ms as Record<string,unknown>).provider,'number');
    assert.equal(typeof (entry.stages_ms as Record<string,unknown>).inference_queue,'number');
    assert.deepEqual(entry.provider_usage,{input_tokens:120,cached_input_tokens:30,cache_write_input_tokens:5,output_tokens:24,reasoning_output_tokens:12});
    assert(!JSON.stringify(entry).includes('Pava Eléctrica'));
  }
});
