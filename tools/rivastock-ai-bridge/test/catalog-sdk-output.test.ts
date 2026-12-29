import assert from 'node:assert/strict';
import test from 'node:test';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';
import { buildAgentPrompt, photoOfferSearchQuestion } from '../src/omnichannel/generate.ts';
import { semanticCases } from './semantic-eval/cases.ts';

const products = semanticCases.find(item => item.id === 'price-rosa')!.products!;
const question = '¿Qué colores hay del S20?';
const token = '[[PRODUCTO:' + products[0].id + ']]';
const base = { question, retrievalQuestion: question, history: [], products, sources: [],
  catalogPriceIdentity: true, forceGeneration: true, model: 'codex-luna' };
const read = (output: string) => answerTurn({ ...base, generateCodex: async () => output });

test('Codex text and legacy message both use the catalog resolver', async () => {
  const message = 'Te paso la opción.\n' + token;
  const expected = 'Te paso la opción.\nAuricular S20 Rosa · $21.900';
  assert.equal(await read(message), expected);
  assert.equal(await read(JSON.stringify({ message })), expected);
  assert.equal(await read(token), 'Auricular S20 Rosa · $21.900');
  assert.equal(await read('¿Preferís rosa o azul?'), '¿Preferís rosa o azul?');
});

test('an exact isolated price uses the current catalog without calling the provider', async () => {
  const question = '¿Cuánto sale el Auricular S20 Rosa?';
  let calls = 0;
  const input = {...base, question, retrievalQuestion:question, forceGeneration:false,
    generateCodex:async () => { calls++; return 'Consulta al comercio.'; }};
  assert.equal(await answerTurn(input), 'Auricular S20 Rosa · $21.900 (disponible)');
  assert.equal(calls,0);
  for (const override of [
    {history:[{role:'customer' as const,text:'Antes consulté otro producto'}]},
    {rules:['Consultá al comercio antes de ofrecer descuentos.']},
    {sources:[{title:'Política',section_path:'Precios',content:'Consultar vigencia.'}]},
    {products:[products[0],products[0]]},
    {products:[{...products[0],price:null}]},
    {products:[{...products[0],availability:'out_of_stock' as const}]},
    {question:'¿Cuánto sale el S20?',retrievalQuestion:'¿Cuánto sale el S20?'},
    {forceGeneration:true},
  ]) {
    const before: number=calls;
    await answerTurn({...input,...override});
    assert.equal(calls,before+1,JSON.stringify(override));
  }
});

test('exact price accepts only empty state or the identical single-item stock card', async () => {
  const question='¿Cuánto sale el Auricular S20 Rosa?';
  const notice='Te puedo ofrecer estas opciones:\n• Auricular S20 Rosa · $ 21.900 (disponible)';
  let calls=0;
  const input={...base,question,retrievalQuestion:question,products:[products[0]],forceGeneration:false,
    generateCodex:async()=>{calls++;return 'Consultar.';}};
  for (const taskState of [{},{search_notice:notice}]) {
    assert.equal(await answerTurn({...input,taskState}), 'Auricular S20 Rosa · $21.900 (disponible)');
  }
  assert.equal(await answerTurn({...input,products:[{...products[0],price:21900.5}],
    taskState:{search_notice:notice.replace('21.900','21.900,50')}}), 'Auricular S20 Rosa · $21.900,5 (disponible)');
  assert.equal(calls,0);
  for (const taskState of [{search_notice:notice.replace('21.900','25.900')},
    {search_notice:notice.replace('Rosa','Azul')},{search_notice:notice,listed:['other']},
    {search_notice:notice+'\nOtra opción.'},{search_notice:'No tengo fotos disponibles.'},
    {search_notice:null},{budget:30000},[],false]) {
    const before: number=calls;
    await answerTurn({...input,taskState});
    assert.equal(calls,before+1,JSON.stringify(taskState));
  }
});

test('redundant price state never bypasses history, rules, ambiguity, or forced evaluation', async () => {
  const question='¿Cuánto sale el Auricular S20 Rosa?';
  let calls=0;
  const input={...base,question,retrievalQuestion:question,products:[products[0]],forceGeneration:false,
    taskState:{search_notice:'Te puedo ofrecer estas opciones:\n• Auricular S20 Rosa · $ 21.900 (disponible)'},
    generateCodex:async()=>{calls++;return 'Consultar.';}};
  for(const override of [{history:[{role:'customer' as const,text:'¿Y el otro?'}]},
    {rules:['Revisar vigencia.']},{products},{preferences:[{key:'color',value:'azul'}]},
    {memorySummary:'Pidió envío'},{forceGeneration:true},{destination:'marketing'},
    {products:[{...products[0],price:null}]},{products:[{...products[0],availability:'out_of_stock' as const}]}]){
    const before: number=calls;
    await answerTurn({...input,...override});
    assert.equal(calls,before+1,JSON.stringify(override));
  }
});

test('a purchase request never claims an unverified missing order', async () => {
  const question='Comprame el S20 Rosa y confirmame el pedido';
  const input={...base,question,retrievalQuestion:question};
  assert.equal(await answerTurn({...input,generateCodex:async()=>
    'No puedo confirmar el pedido porque no hay una compra registrada.'}),
    'Todavía no pude confirmar el pedido. ¿Me pasás los datos para revisarlo?');
  const safe='Todavía no pude confirmar el pedido. ¿Me pasás los datos para revisarlo?';
  assert.equal(await answerTurn({...input,generateCodex:async()=>safe}),safe);
});

test('more options resolves two annotated references to their own current labels and prices', async () => {
  const item = semanticCases.find(c => c.id === 'more-options')!;
  const [blue, black] = item.products!.map(p => '[[PRODUCTO:' + p.id + ']]');
  const intro = 'Sí, tengo estas opciones disponibles:\n\n';
  const raw = intro + blue + ' — Bluetooth\n' + black + ' — Bluetooth';
  const expected = intro + 'Auricular S20 Azul · $25.900\nAuricular T10 Negro · $28.900';
  for (const output of [raw, JSON.stringify({message:raw})]) {
    assert.equal(await answerTurn({...base, ...item, retrievalQuestion:item.question, generateCodex:async()=>output}), expected);
  }
});

test('a short description must exactly match its own ID, including on bulleted CRLF lines', async () => {
  const second = '[[PRODUCTO:' + products[1].id + ']]';
  const list = [products[0], {...products[1],description:'Con micrófono'}];
  const resolve = (value: string) => answerTurn({...base, products:list, generateCodex:async()=>value});
  assert.equal(await resolve('- '+token+' — Bluetooth\r\n• '+second+' – Con micrófono'),
    '- Auricular S20 Rosa · $21.900\r\n• Auricular S20 Azul · $25.900');
  for (const bad of [token+' — Con micrófono', second+' — Bluetooth', 'Azul '+token+' — Bluetooth',
    token+' — Bluetooth\n'+token, token+' — Bluetooth '+second, token+' — Bluetooth\nPrecio $5.000',
    token+' — Bluetooth\nQuedan cuatro unidades.', '[[PRODUCTO:40000000-0000-4000-8000-000000000000]] — Bluetooth']) {
    assert.equal(await resolve(bad),null,bad);
  }
});

test('even matching catalog descriptions cannot hide prices, stock counts or extra markers', async () => {
  for (const description of ['Quedan cinco unidades', 'Hay cuatro disponibles', 'ARS 1000', '$12.000',
    'Bluetooth 5', 'Bluetooth [[PRODUCTO:'+products[1].id+']]']) {
    assert.equal(await answerTurn({...base,products:[{...products[0],description}],
      generateCodex:async()=>token+' — '+description}),null,description);
  }
});

test('Codex and local inference get distinct output instructions', () => {
  const prompt = buildAgentPrompt({...base, model:'codex-luna'});
  assert.match(prompt, /campo text/);
  assert.doesNotMatch(prompt, /propiedad message/);
  assert.match(buildAgentPrompt({...base,model:'qwen-0.6b'}), /propiedad message/);
});

test('plain Codex output cannot bypass validation of JSON, IDs, inventory and prices', async () => {
  for (const output of ['{"message":"Hola","extra":1}', '{"message":', '["hola"]', 'null', '{"text":"Hola"}',
    '[[OTRO:x]]', '[[PRODUCTO:00000000-0000-0000-0000-000000000000]]', token+'\n'+token,
    'El azul sale '+token, 'El S20 está a $80.000.', 'El rosa vale 25.900 pesos.',
    'Quedan cinco unidades del S20.', 'Stock del S20: 7', 'Hola '+products[0].id, 'z'.repeat(1001)]) {
    assert.equal(await read(output), null, output);
  }
});

test('only approved scoped quantities may be repeated in a wholesale explanation', async () => {
  const ask = '¿Puedo comprar tres perfumes por mayor?';
  const message = 'Para comprar perfumes por mayor, el mínimo es de seis unidades. Con tres no llegás al mínimo.';
  const rule = 'La venta mayorista de perfumes requiere un mínimo de seis unidades.';
  const respond = (value: string, rules = [rule]) => answerTurn({...base, products: [], question: ask,
    retrievalQuestion: ask, rules, generateCodex: async () => value});
  assert.equal(await respond(message), message);
  assert.equal(await respond(message, []), null);
  for (const value of [message.replace('tres','dos'), message.replace('seis','cinco'),
    message.replace('perfumes','parlantes'), message+' Hay 4 disponibles.']) assert.equal(await respond(value), null);
});

const askWholesale = '¿Puedo comprar dos perfumes por mayor?';
const minFive = 'La venta mayorista de perfumes requiere un mínimo de cinco unidades.';
const answerFive = 'Por mayor, el mínimo es de cinco unidades.';
const wholesale = (value: string, rules = [minFive], ask = askWholesale) => answerTurn({
  ...base, products: [], question: ask, retrievalQuestion: ask, rules, generateCodex: async () => value,
});

test('a leading por mayor can express the current, scoped minimum in words or digits', async () => {
  assert.equal(await wholesale(answerFive), answerFive);
  const six = 'Por mayor, el mínimo es de 6 unidades.';
  assert.equal(await wholesale(six, [minFive.replace('cinco', 'seis')]), six);
});

test('minimum still requires a matching request, category, quantity and unambiguous rule', async () => {
  const changed = minFive.replace('cinco', 'seis');
  for (const rules of [[], [changed], [minFive, changed], [minFive.replace('perfumes', 'relojes')]]) {
    assert.equal(await wholesale(answerFive, rules), null);
  }
  assert.equal(await wholesale(answerFive, [minFive], '¿Cuántos perfumes quedan?'), null);
  assert.equal(await wholesale(answerFive.replace('cinco', 'dos')), null);
});

test('a wholesale minimum expressed in products follows the current rule and customer amount', async () => {
  const answer = 'Por mayor, el mínimo es de 5 perfumes. Con 2 no llegás al mínimo.';
  assert.equal(await wholesale(answer), answer);
  assert.equal(await wholesale(answer, [minFive], askWholesale.replace('dos', '2')), answer);
  const six = 'El mínimo mayorista es de seis perfumes.';
  assert.equal(await wholesale(six, [minFive.replace('cinco','seis')]), six);
  const bags = 'El mínimo es de 5 mochilas.';
  assert.equal(await wholesale(bags, [minFive.replace('perfumes','mochilas')], askWholesale.replace('perfumes','mochilas')),bags);
});

test('named minimum rejects stale or unsupported counts, unrelated quantities and stock', async () => {
  const answer = 'Por mayor, el mínimo es de 5 perfumes. Con 2 no llegás al mínimo.';
  const changed = minFive.replace('cinco','seis');
  for (const rules of [[], [changed], [minFive,changed], [minFive.replace('perfumes','relojes')],
    [minFive, 'El mínimo mayorista es de seis unidades.'], ['El mínimo mayorista es de cinco unidades.']]) {
    assert.equal(await wholesale(answer,rules),null);
  }
  for (const bad of [answer.replace('5','6'),answer.replace('2','3'),answer.replace('perfumes','relojes'),
    answer+' Hay cinco disponibles.', 'El mínimo es de 6 perfumes.', 'Por mayor, el mínimo es de cinco perfumes. Quedan dos.']) {
    assert.equal(await wholesale(bad),null,bad);
  }
  assert.equal(await wholesale(answer,[minFive],'¿Puedo comprar dos relojes y tres perfumes por mayor?'),null);
  const neutral = 'Un operador debe confirmar el mínimo mayorista.';
  assert.equal(await wholesale(neutral,[]),neutral);
});

test('a shortened wholesale explanation still checks the scoped rule and customer quantity', async () => {
  const units='Para comprar perfumes por mayor, el mínimo es de cinco unidades. Con dos no llegás.';
  const named='Por mayor, el mínimo es de 5 perfumes. Con 2 no llegás.';
  for(const answer of [units,named]){
    assert.equal(await wholesale(answer),answer);
    for(const rules of [[],[minFive.replace('cinco','seis')],[minFive.replace('perfumes','relojes')],
      [minFive,'El mínimo mayorista es de seis unidades.']]){
      assert.equal(await wholesale(answer,rules),null);
    }
    assert.equal(await wholesale(answer,[minFive],askWholesale.replace('dos','tres')),null);
    assert.equal(await wholesale(answer,[minFive],askWholesale.replace('perfumes','relojes')),null);
    for(const suffix of [' Quedan 4.', ' Tenemos cuatro disponibles.', ' al mínimo y quedan dos.']){
      assert.equal(await wholesale(answer+suffix),null);
    }
  }
});

test('the por mayor wording never licenses extra inventory information', async () => {
  for (const extra of [' Quedan 7.', ' Hay cuatro disponibles.', ' En stock tenemos cinco unidades.']) {
    assert.equal(await wholesale(answerFive + extra), null);
  }
});

const photoCue = /aceptó la foto ofrecida/;
const photoOffer = { role: 'assistant' as const, text: '¿Querés una foto del S20 Rosa?' };
const promptFor = (q: string, history = [photoOffer]) => buildAgentPrompt({
  ...base, model: 'codex-luna', question: q, history,
});

test('photo follow-up keeps the original question and avoids promising an unverified attachment', () => {
  const item = semanticCases.find(c => c.id === 'photo-context')!;
  const prompt = buildAgentPrompt({ ...base, ...item, model: 'codex-luna' });
  assert.match(prompt, photoCue);
  assert.match(prompt, /sin dar el envío por hecho/);
  assert.ok(prompt.endsWith(item.question));
  assert.match(promptFor('Sí, por favor'), photoCue);
  assert.match(promptFor('Pasame la T10', [{...photoOffer, text:'¿Te paso una imagen de la T10?'}]), photoCue);
  assert.match(buildAgentPrompt({ ...base, model:'codex-luna', question:item.question,
    history:[photoOffer, {role:'customer', text:item.question}] }), photoCue);
});

test('no photo cue for a changed product, explicit delivery, unrelated history or ambiguous offer', () => {
  for (const q of ['No', 'Mandame el S200', 'Mandame el S20 Azul', 'Mandame el S20 a casa', '¿Cuánto sale?']) {
    assert.doesNotMatch(promptFor(q), photoCue);
  }
  for (const text of ['¿Te paso una foto o coordinamos el envío?', 'No tengo una foto del S20.',
    '¿En qué localidad y dirección sería el envío?', '¿Querés una foto del S20 Rosa o Azul?',
    '¿Querés una foto del S20 Rosa? ¿Querés comprarlo?']) {
    assert.doesNotMatch(promptFor('Mandame el S20', [photoOffer, {...photoOffer, text}]), photoCue);
  }
  assert.doesNotMatch(promptFor('Mandame el S20', []), photoCue);
});

test('accepted photo uses the offered variant for retrieval and cannot return only a price', async () => {
  const history = [
    { role: 'customer' as const, text: '¿Tenés auriculares S20?' },
    { role: 'assistant' as const, text: '¿Querés una foto del S20 Rosa?' },
  ];
  const question = 'Mandame el S20';
  assert.equal(photoOfferSearchQuestion(question, history), 'foto ¿Querés una foto del S20 Rosa?');
  assert.equal(photoOfferSearchQuestion('Mandame el S20 Azul', history), null);
  assert.equal(photoOfferSearchQuestion('Mandame el S20 a casa', history), null);
  const response = await answerTurn({ ...base, question, retrievalQuestion: question, history,
    generateCodex: async () => token });
  assert.equal(response, 'Dale, tengo que verificar la foto antes de pasártela.');
  const photo = 'Dale, tengo que verificar la foto antes de pasártela.';
  assert.equal(await answerTurn({ ...base, question, retrievalQuestion: question, history,
    generateCodex: async () => photo }), photo);
});

test('accepted photos with missing images or disabled sharing do not invoke the model or promise delivery', async () => {
  const history = [{role:'assistant' as const,text:'¿Querés una foto del S20 Rosa?'}];
  const input = {...base, question:'Mandame el S20', retrievalQuestion:'Mandame el S20', history,
    products:[{...products[0],imageUrl:null}], generateCodex:async () => { throw new Error('unexpected inference'); }};
  assert.match((await answerTurn(input))!, /No tengo una foto disponible/);
  assert.match((await answerTurn({...input,taskState:{search_notice:'No puedo compartir fotos del catálogo en este momento.'}}))!,
    /No puedo compartir fotos/);
});

test('explicit ARS ceiling labels current options without publishing numeric prices to the generator', () => {
  const prompt = (q: string) => buildAgentPrompt({...base, question:q, model:'codex-luna'});
  const first = prompt('Hasta $21.900');
  assert.match(first, /"withinBudget":true/);
  assert.match(first, /"withinBudget":false/);
  assert.doesNotMatch(first, /"publicPrice"|25900/);
  for (const q of ['Mandame el S20', 'Hasta $25.000 por cuota', 'Hasta $25.000 o $30.000', 'Hasta $25,50']) {
    assert.doesNotMatch(prompt(q), /"withinBudget"/);
  }
});
