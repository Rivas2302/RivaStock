import test from 'node:test';
import assert from 'node:assert/strict';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';

const products = [{ id:'41111111-1111-4111-8111-111111111111', name:'S20 Rosa', price:21900,
  category:'Audio', description:'', availability:'in_stock' as const }];
const question = '¿Hay stock del S20 Rosa?';
for (const message of [
  'Hay cinco disponibles del S20.', 'Hay 5 disponibles del S20.', 'Tenemos cinco del S20.',
  'El S20 tiene stock. Hay cinco disponibles.', 'El stock es cinco.', 'Quedan veinte.',
  'Disponemos de 12 del S20.', 'Tenemos treinta.', 'Hay treinta unidades del S20.', 'El stock es treinta y cinco.',
]) test('rejects internal quantity: ' + message, async () => {
  const result = await answerTurn({ question, retrievalQuestion:question, products, history:[], sources:[],
    catalogPriceIdentity:true, forceGeneration:true, model:'codex-luna',
    generateCodex:async () => JSON.stringify({ message }) });
  assert.equal(result, null);
});
for (const message of ['El S20 Rosa está disponible.', 'Tenemos el S20 Rosa en stock.',
  'Hay dos opciones disponibles. ¿Cuál preferís?']) test('allows non-quantity availability: ' + message, async () => {
  const result = await answerTurn({ question, retrievalQuestion:question, products, history:[], sources:[],
    catalogPriceIdentity:true, forceGeneration:true, model:'codex-luna',
    generateCodex:async () => JSON.stringify({ message }) });
  assert.equal(result, message);
});
