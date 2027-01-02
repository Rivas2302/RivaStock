import assert from 'node:assert/strict';
import test from 'node:test';
import {scopeConversation,parseCompactScope} from '../src/omnichannel/semanticConversation.ts';
const plan={intent:'purchase',audience:'retail',reference:'new',selected:true,audienceQuote:'',productQuery:'AIRPODS',productQuote:'AIRPODS',locality:'',localityQuote:'',retrievalQuery:'AIRPODS'} as const;
const input={question:'Me gustan los Airpods, ¿me los mandás?',plan,sources:[{title:'Revendedores',section_path:'',content:'Condiciones mayoristas'},{title:'Revendedores',section_path:'',content:'Otros términos'}],rules:Array.from({length:10},(_,i)=>'Enseñanza '+i),skills:[]};
// Forma exacta de las cuatro respuestas observadas: dos fuentes, nueve de diez reglas.
const incomplete=JSON.stringify({sources:[[0,'w',0],[1,'w',0]],rules:Array.from({length:9},(_,i)=>[i,'r',1]),skills:[]});
test('recupera la décima enseñanza sin reclasificar las nueve válidas ni incluir mayoristas',async()=>{
  const calls:string[]=[];
  const result=await scopeConversation(input,async ({prompt})=>{
    calls.push(prompt);
    return calls.length===1?incomplete:JSON.stringify({sources:[],rules:[[0,'r',1]],skills:[]});
  });
  assert.equal(calls.length,2);
  assert.match(calls[0],/"rules":\[0,1,2,3,4,5,6,7,8,9\]/);
  assert.match(calls[1],/"rules":\[\{"index":0,"value":"Enseñanza 9"\}\]/);
  assert.deepEqual(result?.ruleIndexes,[0,1,2,3,4,5,6,7,8,9]);
  assert.deepEqual(result?.sourceIndexes,[]);
});
test('una enseñanza omitida y clasificada mayorista se excluye',async()=>{
  let calls=0;
  const result=await scopeConversation(input,async()=>++calls===1?incomplete:JSON.stringify({sources:[],rules:[[0,'w',1]],skills:[]}));
  assert.deepEqual(result?.ruleIndexes,[0,1,2,3,4,5,6,7,8]);
});
test('si persiste la omisión no autoriza contenido sin clasificar',async()=>{
  let calls=0;
  assert.equal(await scopeConversation(input,async()=>++calls===1?incomplete:JSON.stringify({sources:[],rules:[],skills:[]})),null);
});
test('rechaza duplicados, índices fuera de rango y una clasificación falsa',async()=>{
  const response=JSON.stringify({sources:[[0,'w',0],[0,'s',1]],rules:[],skills:[]});
  assert.equal(await scopeConversation(input,async()=>response),null);
  assert.equal(parseCompactScope(incomplete,{sources:2,rules:10,skills:0},'retail'),null);
});
test('si llegan mensajes nuevos no continúa con inferencias obsoletas',async()=>{
  const controller=new AbortController();
  let calls=0;
  await assert.rejects(scopeConversation(input,async()=>{calls++;controller.abort();return incomplete;},{signal:controller.signal}));
  assert.equal(calls,1);
});
test('una respuesta completa necesita una sola inferencia',async()=>{
  let calls=0;
  const result=await scopeConversation(input,async()=>{calls++;return JSON.stringify({sources:[[0,'w',1],[1,'w',1]],rules:Array.from({length:10},(_,i)=>[i,'r',1]),skills:[]})});
  assert.equal(calls,1);
  assert.equal(result?.rules.length,10);
  assert.equal(result?.sources.length,0);
});
