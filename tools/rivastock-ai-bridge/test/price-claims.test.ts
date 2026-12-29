import assert from 'node:assert/strict';
import test from 'node:test';
import { answerTurn, hasSupportedPrices } from '../src/omnichannel/answerTurn.ts';
import { buildAgentPrompt } from '../src/omnichannel/generate.ts';
import type { CatalogBotProduct } from '../src/omnichannel/types.ts';

const catalog: CatalogBotProduct[] = [
  { name: 'Pava Eléctrica Blanca', price: 34500, category: 'Hogar', description: '', availability: 'in_stock' },
  { name: 'Pava Eléctrica Negra', price: 41200, category: 'Hogar', description: '', availability: 'in_stock' },
];
const hidden = [{ ...catalog[0], price: null }, catalog[1]];
const same = catalog.map(item => ({ ...item, price: 34500 }));
const question = '¿Cuánto salen la Pava Eléctrica Blanca y la Pava Eléctrica Negra?';
const cases: Array<[string, boolean, CatalogBotProduct[]?]> = [
  ['La Pava Eléctrica Blanca sale 34.500 pesos.', true],
  ['La Pava Eléctrica Blanca cuesta 34500 pesos.', true],
  ['La Pava Eléctrica Negra vale 41.200 ARS.', true],
  ['La Pava Eléctrica Blanca sale 34,5 mil pesos.', true],
  ['La Pava Eléctrica Blanca sale 41,2 mil pesos.', false],
  ['La Pava Eléctrica Negra te queda en 41.200.', true],
  ['La Pava Eléctrica Negra te queda en 34.500.', false],
  ['La Pava Eléctrica Blanca está en 41,2 mil.', false],
  ['La Pava Eléctrica Blanca te queda en 34.500.', false, hidden],
  ['La Pava Eléctrica Blanca cuesta $3.4.500.', false],
  ['La Pava Eléctrica Blanca sale $34..500.', false],
  ['La Pava Eléctrica Blanca sale $34.500,00.', true],
  ['La Pava Eléctrica Blanca sale $34,500.00.', true],
  ['La Pava Eléctrica Blanca y la verde a $34.500.', false],
  ['La Pava Eléctrica Negra y el parlante gts a $41.200.', false],
  ['La Pava Eléctrica Negra, la verde a $41.200.', false],
  ['La Pava Eléctrica Blanca y la negra cuestan 34.500 pesos cada una.', true, same],
  ['La Pava Eléctrica Blanca y la negra cuestan 34.500 pesos cada una.', false],
  ['Pava Eléctrica Blanca $34.500, Pava Eléctrica Negra $41.200.', true],
  ['Pava Eléctrica Blanca $41.200, Pava Eléctrica Negra $34.500.', false],
  ['La Pava Eléctrica Negra sale $41.200 y la blanca te queda en 34.500.', true],
  ['La Pava Eléctrica Negra sale $41.200 y la blanca te queda en 41.200.', false],
  ['La Pava Eléctrica Negra y la blanca a $41.200 y la blanca a $34.500.', false],
  ['La Pava Eléctrica Blanca cuesta $34.500 por 2 unidades.', false],
  ['Podés retirar a las 18.', true],
];
for (const [text, expected, products = catalog] of cases) {
  test('catalogue price | ' + text + ' | ' + (expected ? 'accept' : 'reject'), async () => {
    assert.equal(hasSupportedPrices(text, products, question), expected);
    const result = await answerTurn({
      question, retrievalQuestion: question, products, sources: [], history: [],
      model: 'codex-luna', generateCodex: async () => text,
    });
    assert.equal(result, expected ? text : null);
  });
}

const whiteId = '11111111-1111-4111-8111-111111111111';
const blackId = '22222222-2222-4222-8222-222222222222';
const variantGroupId = '33333333-3333-4333-8333-333333333333';
const identifiedCatalog: CatalogBotProduct[] = [
  { ...catalog[0], id: whiteId, variant: { groupId: variantGroupId, name: 'Pava Eléctrica', attribute: 'Color', value: 'Blanca' } },
  { ...catalog[1], id: blackId, variant: { groupId: variantGroupId, name: 'Pava Eléctrica', attribute: 'Color', value: 'Negra' } },
];

test('catalog IDs provide deterministic price references to the model', () => {
  const prompt = buildAgentPrompt({ question, products: identifiedCatalog, sources: [] });
  assert.ok(prompt.includes(`"catalogId":"${whiteId}"`));
  assert.ok(prompt.includes(`"productReference":"[[PRODUCTO:${whiteId}]]"`));
  assert.ok(prompt.includes(`"groupId":"${variantGroupId}"`));
  assert.ok(!prompt.includes('"publicPrice":34500'));
  assert.match(prompt, /objeto JSON válido/);
});

test('answerTurn renders an exact catalog product ID price from the current catalog', async () => {
  const result = await answerTurn({
    question, retrievalQuestion: question, products: identifiedCatalog, sources: [], history: [], model: 'codex-luna',
    generateCodex: async () => JSON.stringify({ message: `Te paso la opción.\n• [[PRODUCTO:${whiteId}]]` }),
  });
  assert.equal(result, 'Te paso la opción.\n• Pava Eléctrica Blanca · $34.500');
});

test('answerTurn rejects an ID price assigned to a different named variant', async () => {
  const result = await answerTurn({
    question, retrievalQuestion: question, products: identifiedCatalog, sources: [], history: [], model: 'codex-luna',
    generateCodex: async () => JSON.stringify({ message: `La Pava Eléctrica Blanca sale [[PRODUCTO:${blackId}]].` }),
  });
  assert.equal(result, null);
});

test('answerTurn rejects unreferenced and unknown catalog prices in the structured response', async () => {
  for (const message of [
    'La Pava Eléctrica Blanca sale $50.000.',
    `[[PRODUCTO:44444444-4444-4444-8444-444444444444]]`,
    `[[PRECIO:${whiteId}]]`,
    `[[PRODUCTO:${whiteId}]]\n[[PRODUCTO:${whiteId}]]`,
    `[[PRODUCTO:${whiteId}]] y [[PRODUCTO:${blackId}]]`,
  ]) {
    const result = await answerTurn({
      question, retrievalQuestion: question, products: identifiedCatalog, sources: [], history: [], model: 'codex-luna',
      generateCodex: async () => JSON.stringify({ message }),
    });
    assert.equal(result, null, message);
  }
});

test('answerTurn accepts an identified catalog answer that contains no price claim', async () => {
  const result = await answerTurn({
    question, retrievalQuestion: question, products: identifiedCatalog, sources: [], history: [], model: 'codex-luna',
    generateCodex: async () => JSON.stringify({ message: 'Sí, tenemos la versión blanca.' }),
  });
  assert.equal(result, 'Sí, tenemos la versión blanca.');
});

test('catalog responses reject internal IDs, stock counts and malformed envelopes', async () => {
  for (const output of [
    JSON.stringify({ message: 'Producto interno ' + whiteId }),
    JSON.stringify({ message: 'Quedan 4 unidades de la Pava Eléctrica Blanca.' }),
    JSON.stringify({ message: 'Tenemos la blanca.', extra: true }),
    'La Pava Eléctrica Blanca sale $34.500.',
  ]) {
    assert.equal(await answerTurn({
      question, retrievalQuestion: question, products: identifiedCatalog, sources: [], history: [], model: 'codex-luna',
      catalogPriceIdentity: true, generateCodex: async () => output,
    }), null);
  }
});

test('required catalog identity never quotes an unidentified product', async () => {
  assert.equal(hasSupportedPrices('La Pava Eléctrica Blanca sale $34.500.', catalog, question, true), false);
  assert.equal(await answerTurn({
    question, retrievalQuestion: question, products: catalog, sources: [], history: [], model: 'codex-luna',
    catalogPriceIdentity: true,
    generateCodex: async () => JSON.stringify({ message: 'La Pava Eléctrica Blanca sale $34.500.' }),
  }), null);
});

test('catalog labels and prices are rendered together for each variant ID', async () => {
  const result = await answerTurn({
    question, retrievalQuestion: question, products: identifiedCatalog, sources: [], history: [], model: 'codex-luna',
    generateCodex: async () => JSON.stringify({ message: `• [[PRODUCTO:${blackId}]]\n• [[PRODUCTO:${whiteId}]]` }),
  });
  assert.equal(result, '• Pava Eléctrica Negra · $41.200\n• Pava Eléctrica Blanca · $34.500');
});

test('variants with the same product name retain their own attribute and price', async () => {
  const products = identifiedCatalog.map(product => ({ ...product, name: 'Pava Eléctrica' }));
  const result = await answerTurn({
    question, retrievalQuestion: question, products, sources: [], history: [], model: 'codex-luna',
    generateCodex: async () => JSON.stringify({ message: `[[PRODUCTO:${whiteId}]]\n[[PRODUCTO:${blackId}]]` }),
  });
  assert.equal(result, 'Pava Eléctrica · Color: Blanca · $34.500\nPava Eléctrica · Color: Negra · $41.200');
});

test('catalog variant labels cannot inject lines, references or prices', async () => {
  for (const value of ['Blanca\nOtra línea', 'Blanca [[PRODUCTO:otro]]', 'Blanca $1.000']) {
    const products = [{ ...identifiedCatalog[0], variant: { ...identifiedCatalog[0].variant!, value } }];
    const result = await answerTurn({ question, retrievalQuestion: question, products, sources: [], history: [], model: 'codex-luna',
      generateCodex: async () => JSON.stringify({ message: `[[PRODUCTO:${whiteId}]]` }) });
    assert.equal(result, null, value);
  }
});

test('quick replies use the selected variant ID and respect hidden prices', async () => {
  const products = identifiedCatalog.map(product => ({ ...product, name: 'Pava Eléctrica' }));
  const ask = (question: string, catalog: CatalogBotProduct[]) => answerTurn({
    question, retrievalQuestion: question, products: catalog, sources: [], history: [], model: 'qwen-0.6b',
  });
  const white = await ask('Cuánto sale la pava eléctrica blanca', products);
  assert.ok(white?.includes('Pava Eléctrica · Color: Blanca · $34.500 (disponible)'));
  assert.ok(!white?.includes('$41.200'));
  const hidden = await ask('Cuánto sale la pava eléctrica blanca', [{ ...products[0], price: null }]);
  assert.ok(hidden?.includes('Color: Blanca'));
  assert.ok(!hidden?.includes('$'));
});
