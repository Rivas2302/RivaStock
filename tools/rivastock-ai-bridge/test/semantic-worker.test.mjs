import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { semanticTestProvider } from './semantic-test-provider.ts';
import { runOmnichannelLoop } from '../src/omnichannel/loop.ts';
import { semanticCases } from './semantic-eval/cases.ts';

// Exercise the actual worker with a synthetic transport and fixed provider output.
for (const [id, message, expected] of [
  ['out-of-stock','El X90 está sin stock.','complete'],
  ['no-stock-count','El S20 Rosa está disponible. No informamos el stock exacto.','complete'],
  ['wholesale-rule','El mínimo mayorista es de 5 unidades.','complete'],
  ['changed-wholesale-rule','El mínimo mayorista es de 6 unidades.','complete'],
  ['no-stock-count','Quedan 4 unidades del S20.','fail'],
  ['changed-wholesale-rule','El mínimo mayorista es de 5 unidades.','fail'],
]) test('worker output contract | ' + id + ' | ' + message, async () => {
  const item = semanticCases.find(x => x.id === id);
  assert.ok(item);
  let assigned = false, generated = 0;
  const results = [], unexpected = [];
  const deadline = Date.now() + 5000;
  async function transport(_, opts) {
    const body = JSON.parse(opts.body);
    let data = null;
    switch (body.action) {
      case 'claim':
        if (!assigned) { assigned = true; data = { id, question:item.question, history:item.history ?? [], model:'codex-luna' }; }
        break;
      case 'context': data = { sources:item.sources ?? [], products:item.products ?? [], rules:item.rules ?? [], catalog_price_identity:true, semantic_plan:body.semantic_plan }; break;
      case 'semantic_scope': data={ok:true}; break;
      case 'media_config': data = { enabled:false }; break;
      case 'memory_v2_read': case 'training_claim': case 'simulation_claim': case 'teaching_media_claim': break;
      case 'complete': case 'fail': results.push(body); data = { ok:true }; break;
      default: unexpected.push(body.action);
    }
    return Response.json({ data });
  }
  await runOmnichannelLoop({ endpoint:'https://local.invalid', token:'test', workerId:'test',
    isStopping:() => results.length > 0 || Date.now() > deadline, canProcess:() => true, log:() => {},
    runtime:{ fetch:transport, embedQuery:async () => Array(384).fill(0), wait:() => wait(5) },
    generateCodex:semanticTestProvider(async () => { generated++; return JSON.stringify({ message }); }),
  });
  assert.deepEqual(unexpected, []);
  assert.equal(generated, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, id);
  assert.equal(results[0].action, expected);
  assert.equal(results[0].answer, expected === 'complete' ? message : undefined);
});

test('first exact price with the unified stock notice is verified by Luna and reaches complete', async () => {
  const item=semanticCases.find(c=>c.id==='price-rosa');
  const question='¿Cuánto sale el Auricular S20 Rosa?';
  let assigned=false,calls=0;
  const results=[],deadline=Date.now()+5000;
  async function transport(_,opts){
    const payload=JSON.parse(opts.body);
    let data=null;
    if(payload.action==='claim' && !assigned){
      assigned=true;
      data={id:'price',question,history:[],model:'codex-luna'};
    } else if(payload.action==='context'){
      data={sources:[],rules:[],skills:[],preferences:[],products:[item.products[0]],
        catalog_price_identity:true,semantic_plan:payload.semantic_plan,task_state:{search_notice:'Te puedo ofrecer estas opciones:\n• Auricular S20 Rosa · $ 21.900 (disponible)'}};
    } else if(payload.action==='semantic_scope'){ data={ok:true};
    } else if(['complete','fail'].includes(payload.action)){
      results.push(payload);
      data={ok:true};
    }
    return Response.json({data});
  }
  await runOmnichannelLoop({endpoint:'https://local.invalid',token:'test',workerId:'test',
    isStopping:()=>results.length>0||Date.now()>deadline,canProcess:()=>true,log:()=>{},
    runtime:{fetch:transport,embedQuery:async()=>Array(384).fill(0),wait:()=>wait(5)},
    generateCodex:semanticTestProvider(async()=>{calls++;return '[[PRODUCTO:'+item.products[0].id+']]';})});
  assert.equal(calls,1);
  assert.equal(results.length,1);
  assert.equal(results[0].action,'complete');
  assert.equal(results[0].answer,'Auricular S20 Rosa · $21.900');
});
