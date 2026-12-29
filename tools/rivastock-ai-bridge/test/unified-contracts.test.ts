import test from 'node:test';
import assert from 'node:assert/strict';
import { contextualQuestion } from '../src/omnichannel/context.ts';
import { mandatoryRules, selectContextItems } from '../src/omnichannel/contextBudget.ts';
import { answerTurn, hasSupportedPrices } from '../src/omnichannel/answerTurn.ts';
import { selectSimulationProducts } from '../src/omnichannel/simulation.ts';
import { groundedQuickReply } from '../src/omnichannel/quickReply.ts';
import { buildTeachingContext } from '../src/teachingContext.ts';
import type { AgentHistoryMessage, CatalogBotProduct } from '../src/omnichannel/types.ts';

const history: AgentHistoryMessage[]=[
  {role:'customer',text:'Busco auriculares S20 hasta $30.000'},
  {role:'assistant',text:'Te mostré Auricular S20 Rosa y Azul.'},
];
const product=(name:string,price:number|null,availability:CatalogBotProduct['availability']='in_stock'):CatalogBotProduct=>
  ({name,price,availability,category:'Audio',description:'Bluetooth'});
const products=[product('Auricular S20 Rosa',21900),product('Auricular S20 Azul',25900)];

const references: Array<[string,()=>void]>=[
  ['empty history cannot resolve an ordinal',()=>assert.equal(contextualQuestion('¿El segundo?',[]),'¿El segundo?')],
  ['an ordinal includes the preceding answer',()=>assert.match(contextualQuestion('¿El segundo?',history),/S20 Rosa y Azul/)],
  ['a continuation includes the previous budget',()=>assert.match(contextualQuestion('¿Tenés más?',history),/30\.000/)],
  ['a new named product does not inherit the old query',()=>assert.equal(contextualQuestion('Busco parlantes',history),'Busco parlantes')],
  ['a short confirmation retains the preceding question',()=>assert.match(contextualQuestion('Dale',history),/Contexto de la conversación/)],
  ['a delivery address is treated as a response to prior context',()=>assert.match(contextualQuestion('Calle 123',history),/Contexto de la conversación/)],
  ['a duplicate incoming message is excluded from prior history',()=>assert.equal(
    contextualQuestion('¿Tenés más?',[...history,{role:'customer',text:'¿Tenés más?'}]),
    contextualQuestion('¿Tenés más?',history))],
  ['a long history uses the most recent customer turns',()=>{const h=Array.from({length:100},(_,i)=>({role:'customer' as const,text:'Consulta '+i}));
    const r=contextualQuestion('¿Más?',h);assert.match(r,/Consulta 99/);assert.doesNotMatch(r,/Consulta 0 \|/);}],
  ['an unrelated question does not include private chat history',()=>assert.doesNotMatch(contextualQuestion('¿Cuál es la garantía?',history),/S20 Rosa/)],
  ['followup context has a bounded size',()=>assert.ok(contextualQuestion('¿Más?',[{role:'customer',text:'x'.repeat(5000)}]).length<=1500)],
];
for(const [name,run] of references) test('references · '+name,run);

const selection: Array<[string,string,string[],string[],string[]]>=[
  ['budget includes only affordable headphones','Busco auriculares hasta $25.000',[],[],['aur-1']],
  ['inclusive budget boundary','Auriculares hasta $25.900',[],[],['aur-1','aur-2']],
  ['zero budget excludes all products','Auriculares hasta $0',[],[],[]],
  ['unavailable speaker excluded','Busco parlantes',[],[],['par-1']],
  ['unknown category has no invented products','Busco una licuadora',[],[],[]],
  ['more excludes the first delivered item','¿Más opciones?',['Busco auriculares hasta $30.000'],['aur-1'],['aur-2','aur-3']],
  ['more after exhaustion returns empty','¿Más?',['Auriculares hasta $30.000'],['aur-1','aur-2','aur-3'],[]],
  ['a new category drops the prior budget','Busco parlantes',['Auriculares hasta $10.000'],[],['par-1']],
  ['a new explicit budget overrides the previous one','Más opciones hasta $22.000',['Auriculares hasta $30.000'],[],['aur-1']],
  ['an explicit model excludes other models','Busco S20',[],[],['aur-1','aur-2']],
  ['an unavailable model is never substituted','Busco auriculares S21',[],[],[]],
];
for(const [name,q,h,shown,expected] of selection) test('catalog fixture · '+name,()=>{
  assert.deepEqual(selectSimulationProducts(q,h,shown).map(p=>p.id),expected);
});

const prices: Array<[string,string,CatalogBotProduct[],boolean]>=[
  ['plain supported amount','Auricular S20 Rosa $21900',products,true],
  ['Argentine thousands separator','Auricular S20 Rosa $21.900',products,true],
  ['currency suffix','Auricular S20 Azul 25.900 pesos',products,true],
  ['currency code','Auricular S20 Azul 25900 ARS',products,true],
  ['bare amount after an explicit price verb','Auricular S20 Rosa cuesta 21.900',products,true],
  ['wrong bare amount after an explicit price verb','Auricular S20 Rosa cuesta 25.900',products,false],
  ['malformed currency amount','Auricular S20 Rosa cuesta $-25.900',products,false],
  ['currency marker without an amount','Auricular S20 Rosa sale ARS desconocido',products,false],
  ['unsupported price','Auricular S20 Rosa $20.000',products,false],
  ['one unsupported price among two','Auricular S20 Rosa $21.900 o $99.000',products,false],
  ['hidden price cannot be asserted','Oculto $21.900',[product('Oculto',null)],false],
  ['no price evidence','Auricular S20 Rosa $21.900',[],false],
  ['no monetary assertion','Te paso las opciones',[],true],
  ['both verified prices','Auricular S20 Rosa $21.900 o Auricular S20 Azul $25.900',products,true],
  ['different decimal value','Auricular S20 Rosa $21.900,50',products,false],
  ['verified decimal value','Decimal $21.900,50',[product('Decimal',21900.5)],true],
  ['interchanged product and variant prices','Auricular S20 Rosa $25.900 y Auricular S20 Azul $21.900',products,false],
  ['matching variant prices in a sentence','Auricular S20 Rosa $21.900 y Auricular S20 Azul $25.900',products,true],
  ['price without a product association','Sale $21.900',products,false],
  ['ambiguous shared product list','Auricular S20 Rosa y Azul $21.900 y $25.900',products,false],
];
for(const [name,answer,items,expected] of prices) test('price validation · '+name,()=>assert.equal(hasSupportedPrices(answer,items),expected));

test('answer generation rejects a supported amount assigned to another variant',async()=>{
  const base={question:'Busco ambos S20',retrievalQuestion:'Busco ambos S20',history:[],sources:[],products,
    model:'codex-luna',generateCodex:async()=>
      'Auricular S20 Rosa $25.900 y Auricular S20 Azul $21.900'};
  assert.equal(await answerTurn(base),null);
  assert.equal(await answerTurn({...base,generateCodex:async()=>
    'Auricular S20 Rosa $21.900 y Auricular S20 Azul $25.900'}),
    'Auricular S20 Rosa $21.900 y Auricular S20 Azul $25.900');
});

const windowsPriceCases: Array<[string,string,string,CatalogBotProduct[],boolean]>=[
  ['P1 rejects a wrong amount with an ARS prefix','El Auricular S20 Rosa sale ARS 25.900.','Busco Auricular S20 Rosa',products,false],
  ['P2 rejects a wrong amount written as mil pesos','El Auricular S20 Rosa sale 30 mil pesos.','Busco Auricular S20 Rosa',products,false],
  ['P3 checks one shared amount against every named variant','El Auricular S20 Rosa y el Auricular S20 Azul cuestan $25.900 cada uno.','Busco ambos modelos',products,false],
  ['P4 rejects a known product price attached to an unknown product','El Auricular S20 Rosa sale $21.900 y el Parlante GTS cuesta $21.900.','Busco esos productos',products,false],
  ['P5 resolves a shortened variant name from the customer question','Auricular S20 Rosa $21.900 y el azul $21.900.','¿Cuánto cuestan Auricular S20 Rosa y Auricular S20 Azul?',products,false],
  ['P6 rejects a price hidden from public catalogue evidence','El Auricular S20 Rosa sale ARS 21.900.','Busco Auricular S20 Rosa',[product('Auricular S20 Rosa',null),products[1]],false],
  ['P7 rejects a variant that is absent from the catalogue','El Auricular S20 Verde sale $21.900.','Busco Auricular S20 Verde',products,false],
  ['P8 rejects a wrong shared price for two explicit variants','Auricular S20 Rosa y Auricular S20 Azul cuestan $25.900 cada uno.','Busco ambos S20',products,false],
  ['P9 accepts a shared price when both public prices agree','Auricular S20 Rosa y Auricular S20 Azul cuestan $21.900 cada uno.','Busco ambos S20',[products[0],product('Auricular S20 Azul',21900)],true],
  ['P10 accepts distinct ARS-prefixed prices for each exact variant','Auricular S20 Rosa ARS 21.900 y Auricular S20 Azul ARS 25.900.','Busco ambos S20',products,true],
];
for(const [name,answer,question,items,expected] of windowsPriceCases){
  test('Windows price regression · '+name,async()=>{
    assert.equal(hasSupportedPrices(answer,items,question),expected);
    const result=await answerTurn({question,retrievalQuestion:question,history:[],sources:[],products:items,
      model:'codex-luna',generateCodex:async()=>answer});
    assert.equal(result,expected?answer:null);
  });
}
test('Windows price regression · a short variant follow-up uses bounded conversation context',async()=>{
  const answer='El azul cuesta $21.900.';
  const input={question:'¿Y el azul?',retrievalQuestion:'Contexto de la conversación: Auricular S20 Rosa y Auricular S20 Azul. ¿Y el azul?',
    history:[],sources:[],products,model:'codex-luna',generateCodex:async()=>answer};
  assert.equal(await answerTurn(input),null);
  assert.equal(await answerTurn({...input,generateCodex:async()=>'El azul cuesta $25.900.'}),'El azul cuesta $25.900.');
});

const budgets: Array<[string,()=>void]>=[
  ['all rules retained beyond forty',()=>assert.equal(mandatoryRules(Array.from({length:60},(_,i)=>'Regla '+i)).length,60)],
  ['blank rules rejected',()=>assert.throws(()=>mandatoryRules(['  ']))],
  ['oversized individual rule rejected',()=>assert.throws(()=>mandatoryRules(['x'.repeat(1201)]))],
  ['UTF-8 bytes count toward limit',()=>assert.throws(()=>mandatoryRules(['á'.repeat(10)],20))],
  ['invalid budget rejected',()=>assert.throws(()=>mandatoryRules([],NaN))],
  ['empty rules fit minimal JSON',()=>assert.deepEqual(mandatoryRules([],2),[])],
  ['no partial context item',()=>assert.deepEqual(selectContextItems(['abcdef'],4).selected,[])],
  ['small items can follow an omitted item',()=>assert.deepEqual(selectContextItems(['a'.repeat(40),'b'],5).selected,['b'])],
  ['omissions are counted',()=>assert.equal(selectContextItems(['long','x'],5).omitted,1)],
  ['empty context includes JSON overhead',()=>assert.equal(selectContextItems([],2).bytes,2)],
  ['invalid optional budget rejected',()=>assert.throws(()=>selectContextItems([],1))],
  ['context preserves order',()=>assert.deepEqual(selectContextItems(['a','b'],9).selected,['a','b'])],
];
for(const [name,run] of budgets) test('context budget · '+name,run);

const quick: Array<[string,()=>void]>=[
  ['greeting without products',()=>assert.match(groundedQuickReply('¡Hola!',[])??'',/Hola/)],
  ['unmatched model cannot invent a product',()=>assert.equal(groundedQuickReply('Busco P9',products),null)],
  ['policy questions defer to full context',()=>assert.equal(groundedQuickReply('¿Qué garantía tiene S20?',products),null)],
  ['delivery questions defer to full context',()=>assert.equal(groundedQuickReply('¿Envían S20?',products),null)],
  ['payment questions defer to full context',()=>assert.equal(groundedQuickReply('¿Cómo pago S20?',products),null)],
  ['known price appears in response',()=>assert.match(groundedQuickReply('Precio S20 Rosa',products)??'',/21\.900/)],
  ['unknown price is omitted',()=>assert.doesNotMatch(groundedQuickReply('Precio S20 Rosa',[product('Auricular S20 Rosa',null)])??'',/\$/)],
  ['unavailable product is labeled',()=>assert.match(groundedQuickReply('Precio S20',[product('Auricular S20',100,'out_of_stock')])??'',/sin disponibilidad/)],
  ['empty input yields no answer',()=>assert.equal(groundedQuickReply('',products),null)],
  ['cheap query orders matching products by price',()=>{const r=groundedQuickReply('S20 barato',[...products].reverse())??'';
    assert.ok(r.indexOf('Rosa')<r.indexOf('Azul'));}],
];
for(const [name,run] of quick) test('quick reply · '+name,run);

test('teaching context cannot grant tools and retains the full approved text',()=>{
  const text='Si piden más, conservá el presupuesto.';
  const context=buildTeachingContext([text]);
  assert.match(context,/No conceden permisos/);assert.ok(context.includes(JSON.stringify(text)));
});
