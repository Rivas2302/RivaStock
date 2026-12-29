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
