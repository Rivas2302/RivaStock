import assert from 'node:assert/strict';
import test from 'node:test';
import { groundedQuickReply } from '../src/omnichannel/quickReply.ts';
import type { CatalogBotProduct } from '../src/omnichannel/types.ts';

const products: CatalogBotProduct[] = [
  {name:'Auricular Samsung',category:'Audio',description:'',availability:'in_stock',price:5200},
  {name:'Auricular AKG',category:'Audio',description:'',availability:'in_stock',price:6000},
  {name:'Pava eléctrica',category:'Cocina',description:'',availability:'out_of_stock',price:null},
];
test('greets without generating unsupported claims', () => {
  assert.equal(groundedQuickReply('Hola', products),'¡Hola! ¿En qué te puedo ayudar?');
});
test('offers matching catalog products with only published prices', () => {
  const answer=groundedQuickReply('Hola necesito un auricular barato\nHola',products);
  assert.ok(answer && answer.includes('Auricular Samsung') && answer.includes('$ 5.200'));
  assert.ok(answer.indexOf('Auricular Samsung') < answer.indexOf('Auricular AKG'));
  assert.ok(!answer.includes('Pava'));
});
test('does not invent a price or answer unrelated questions with products', () => {
  const answer=groundedQuickReply('Cuánto sale la pava',products);
  assert.ok(answer?.includes('sin disponibilidad inmediata'));
  assert.ok(!answer?.includes('$'));
  assert.equal(groundedQuickReply('Cuál es la garantía del envío',products),null);
  assert.equal(groundedQuickReply('Dónde está mi pedido',products),null);
});

test('matches plural searches and includes more than three products', () => {
  const many: CatalogBotProduct[] = Array.from({length: 7}, (_, i) => ({
    name: 'Auricular modelo ' + (i + 1), category: 'Audio', description: '', availability: 'in_stock', price: 1000 + i,
  }));
  const answer = groundedQuickReply('Quiero auriculares', many);
  assert.ok(answer?.includes('Auricular modelo 7'));
});
