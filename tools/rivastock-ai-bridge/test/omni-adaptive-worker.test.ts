import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { runOmnichannelLoop } from '../src/omnichannel/loop.ts';
import { semanticTestProvider } from './semantic-test-provider.ts';

test('concurrent conversations keep their own history and product references',async()=>{
  const products=[
    {id:'41111111-1111-4111-8111-111111111111',name:'Auricular S20 Rosa',category:'Audio',description:'Rosa',availability:'in_stock',price:21900,imageUrl:'https://example.invalid/rosa.jpg'},
    {id:'42222222-2222-4222-8222-222222222222',name:'Auricular S20 Azul',category:'Audio',description:'Azul',availability:'in_stock',price:23900,imageUrl:'https://example.invalid/azul.jpg'},
  ];
  const tasks=[
    {id:'rosa',question:'¿Cuánto sale el S20 Rosa?',history:[]},
    {id:'azul',question:'¿Me pasás una foto del S20 Azul?',history:[]},
    {id:'largo',question:'¿Y cuánto sale ese?',history:Array.from({length:36},(_,i)=>({
      role:i%2?'assistant':'customer',text:i===34?'Quiero el S20 Rosa':'Conversación anterior',
    }))},
  ];
  const results:Array<{id:string;action:string;answer?:string}>=[];
  let active=0,peak=0;
  const transport:typeof fetch=async(_url,init)=>{
    const body=JSON.parse(String(init?.body));let data:unknown=null;
    if(body.action==='claim')data=tasks.shift()??null;
    if(body.action==='media_config')data={enabled:false};
    if(body.action==='turn_current')data={current:true};
    if(body.action==='context')data={sources:[],rules:[],skills:[],products,
      catalog_price_identity:true,semantic_plan:body.semantic_plan};
    if(body.action==='semantic_scope')data={ok:true};
    if(body.action==='complete'||body.action==='fail'){results.push(body);data={ok:true};}
    return Response.json({data});
  };
  const deadline=Date.now()+10000;
  await runOmnichannelLoop({endpoint:'https://test.invalid',token:'test',workerId:'test',
    canProcess:()=>true,isStopping:()=>results.length===3||Date.now()>deadline,log:()=>{},
    runtime:{fetch:transport,embedQuery:async()=>Array(384).fill(0),wait:()=>wait(2)},
    generateCodex:semanticTestProvider(async({prompt})=>{
      active++;peak=Math.max(peak,active);await wait(20);active--;
      if(prompt.includes('PREGUNTA ACTUAL: ¿Me pasás una foto'))
        return 'Te paso la foto.\n[[PRODUCTO:'+products[1].id+']]';
      return '[[PRODUCTO:'+products[0].id+']]';
    }),
  });
  assert.equal(results.length,3);
  assert.ok(peak>1 && peak<=4);
  assert.ok(results.every(r=>r.action==='complete'),JSON.stringify(results.map(r=>({id:r.id,action:r.action}))));
  assert.match(results.find(r=>r.id==='rosa')!.answer!,/21\.900/);
  assert.match(results.find(r=>r.id==='azul')!.answer!,/foto[\s\S]*23\.900/i);
  assert.match(results.find(r=>r.id==='largo')!.answer!,/21\.900/);
});
