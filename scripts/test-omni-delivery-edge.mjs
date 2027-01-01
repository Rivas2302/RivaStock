import test from 'node:test';
import assert from 'node:assert/strict';
import { validSemanticPlan } from '../supabase/functions/_shared/omniDeliveryFollowup.ts';
import { parseSemanticPlan, parseScope, planConversation, scopeConversation } from '../tools/rivastock-ai-bridge/src/omnichannel/semanticConversation.ts';

const history=[
  {role:'customer',text:'Me interesa el auricular S20'},
  {role:'assistant',text:'El auricular S20 está disponible.'},
];
const plan={intent:'delivery',audience:'retail',audienceQuote:'',productQuery:'auricular S20',
  productQuote:'auricular S20',reference:'keep',selected:true,locality:'',localityQuote:'',
  retrievalQuery:'condiciones de entrega minorista'};
const input={question:'¿Qué vale el envío?',history};

test('natural consecutive delivery requests retain the selected product through semantic output',()=>{
  for(const question of ['¿Qué vale el envío?','¿Cuánto me cobran para mandarlo?','¿Puedo pasar a retirarlo o hacen envíos?',
    'Y para traerlo a casa, ¿cómo sería?','¿Y si lo paso a buscar?','¿Lo acercan hasta acá?']) {
    const parsed=parseSemanticPlan(JSON.stringify(plan),{question,history});
    assert.equal(parsed?.productQuery,'auricular S20',question);
    assert.equal(parsed?.intent,'delivery');
    assert.equal(validSemanticPlan(parsed),true);
  }
});
test('new product and unknown references cannot inherit a fabricated selection',()=>{
  assert.equal(parseSemanticPlan(JSON.stringify({...plan,productQuery:'televisor 80',productQuote:'televisor 80'}),input),null);
  const fresh=parseSemanticPlan(JSON.stringify({...plan,reference:'new',selected:false,
    productQuery:'parlante azul',productQuote:'parlante azul',intent:'product'}),
    {question:'Ahora quiero el parlante azul',history});
  assert.equal(fresh?.reference,'new');
  assert.equal(fresh?.selected,false);
  assert.equal(parseSemanticPlan(JSON.stringify({...plan,productQuery:'',productQuote:'',reference:'keep'}),
    {question:'¿Y eso?',history:[]})?.reference,'none');
});
test('wholesale requires customer evidence or durable prior wholesale state',()=>{
  const raw=JSON.stringify({...plan,audience:'wholesale',audienceQuote:'quiero comprar por mayor'});
  assert.equal(parseSemanticPlan(raw,input)?.audience,'unknown');
  assert.equal(parseSemanticPlan(raw,{...input,history:[...history,{role:'customer',text:'Quiero comprar por mayor'}]})?.audience,'wholesale');
  assert.equal(parseSemanticPlan(raw,{...input,memory:{audience:'wholesale'}})?.audience,'wholesale');
});
test('locality must be grounded in customer data',()=>{
  assert.equal(parseSemanticPlan(JSON.stringify({...plan,locality:'General Pico',localityQuote:'General Pico'}),input),null);
  assert.equal(parseSemanticPlan(JSON.stringify({...plan,locality:'General Pico',localityQuote:'Soy de General Pico'}),
    {question:'Soy de General Pico, ¿qué vale el envío?',history})?.locality,'General Pico');
});
test('scope excludes wholesale and unknown material from retail and checks every index',()=>{
  const output=JSON.stringify({sources:[{index:0,scope:'wholesale',relevant:true},{index:1,scope:'retail',relevant:true},
    {index:2,scope:'unknown',relevant:true},{index:3,scope:'shared',relevant:true}],
    rules:[{index:0,scope:'wholesale',relevant:true}],skills:[]});
  assert.deepEqual(parseScope(output,{sources:4,rules:1,skills:0},'retail'),
    {sourceIndexes:[1,3],ruleIndexes:[],skillIndexes:[]});
  assert.equal(parseScope(output,{sources:3,rules:1,skills:0},'retail'),null);
  assert.equal(parseScope(JSON.stringify({sources:[{index:0,scope:'shared',relevant:true},
    {index:0,scope:'shared',relevant:true}],rules:[],skills:[]}),{sources:2,rules:0,skills:0},'retail'),null);
});
test('Luna is required for planning and source review, malformed results fail closed',async()=>{
  const calls=[];
  const generate=async request=>{calls.push(request);return calls.length===1?JSON.stringify(plan):'invalid';};
  const result=await planConversation(input,generate);
  assert.equal(result?.intent,'delivery');
  assert.equal(await scopeConversation({question:input.question,plan:result,sources:[],rules:[],skills:[]},generate),null);
  assert.equal(calls.length,2);
  assert.ok(calls.every(c=>c.model==='gpt-6-luna' && c.effort==='xhigh'));
  assert.equal(await planConversation(input,async()=>'{broken'),null);
});
test('invalid plans and unsupported audiences are rejected at the edge',()=>{
  assert.equal(validSemanticPlan({...plan,audience:'all'}),false);
  assert.equal(validSemanticPlan({...plan,selected:'true'}),false);
  assert.equal(validSemanticPlan({...plan,retrievalQuery:'x'.repeat(301)}),false);
});
