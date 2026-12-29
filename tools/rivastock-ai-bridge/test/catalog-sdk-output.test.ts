import assert from 'node:assert/strict';
import test from 'node:test';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';
import { buildAgentPrompt } from '../src/omnichannel/generate.ts';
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
