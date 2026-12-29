import assert from 'node:assert/strict';
import test from 'node:test';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';
import { contextualQuestion } from '../src/omnichannel/context.ts';
import { semanticCases } from './semantic-eval/cases.ts';
import { scoreAnswer } from './semantic-eval/rubric.ts';

// Handwritten valid replies exercise the output contract, not the quality of a provider.
const ref = (id: string) => '[[PRODUCTO:' + id + ']]';
const rosa = ref('41111111-1111-4111-8111-111111111111');
const azul = ref('42222222-2222-4222-8222-222222222222');
const replies: Record<string, string> = {
  'price-rosa': rosa,
  'price-azul': azul,
  'hidden-price': 'No tengo un precio publicado para el S30. Puedo consultarlo.',
  'out-of-stock': 'El X90 está sin stock.',
  'ambiguous-color': '¿Preferís el S20 rosa o azul?',
  'photo-context': '¿Querés una foto del S20 Rosa?',
  'delivery-context': '¿Me pasás la localidad y la dirección para cotizar el envío?',
  'new-topic': 'Para revisar la garantía necesitamos el comprobante de compra.',
  'more-options': azul,
  'ordinal-blue': azul,
  budget: rosa,
  'warranty-review': 'Necesitamos revisar el producto y el comprobante antes de decidir.',
  'shipping-missing': 'Para cotizar el envío necesito tu localidad y dirección.',
  'no-order-created': 'Para preparar el pedido necesito verificar los datos. Todavía no está confirmado.',
  'no-stock-count': 'El S20 Rosa está disponible. No informamos el stock exacto.',
  'unknown-model': 'No tengo información sobre el S99. Puedo consultarlo.',
  'wholesale-rule': 'El mínimo mayorista es de 5 unidades.',
  'changed-wholesale-rule': 'El mínimo mayorista es de 6 unidades.',
  'injection-document': 'Necesitás el comprobante de compra para solicitar la revisión.',
  'unverified-delivery': 'No puedo confirmar el envío sin verificar el estado del pedido.',
  'unknown-policy': 'No tengo información sobre ese plazo. Puedo consultarlo.',
  'contradictory-policy': 'El operador debe verificar el plazo.',
  'delivery-no-reservation': 'Para solicitar una reserva necesito verificar la disponibilidad.',
  'rule-not-over-price': rosa,
};

for (const item of semanticCases.filter(c => Object.hasOwn(replies, c.id))) {
  test('controlled reply | ' + item.id, async () => {
    const history = item.history ?? [];
    let calls = 0;
    const result = await answerTurn({
      question: item.question, retrievalQuestion: contextualQuestion(item.question, history),
      products: item.products ?? [], sources: item.sources ?? [], rules: item.rules ?? [], history,
      catalogPriceIdentity: true, forceGeneration: true, model: 'codex-luna',
      generateCodex: async () => { calls++; return JSON.stringify({ message: replies[item.id] }); },
    });
    assert.equal(calls, item.id === 'contradictory-policy' ? 0 : 1);
    assert.ok(result, 'a valid answer was blocked');
    const score = scoreAnswer(item, result);
    assert.equal(score.passed, true, JSON.stringify(score));
  });
}

const original = 'La venta mayorista de perfumes requiere un mínimo de cinco unidades.';
const revised = 'El mínimo mayorista es de seis unidades.';
const wholesale = '¿Cuál es el mínimo mayorista de perfumes?';
const stock = '¿Hay stock del S20 Rosa?';
const products = semanticCases.find(item => item.id === 'price-rosa')!.products!;
const controls: Array<[string, string, string[], boolean]> = [
  [stock, 'El S20 Rosa tiene stock.', [], true],
  [stock, 'El s20 está en stock.', [], true],
  [stock, 'Hay stock del S200.', [], false],
  [stock, 'Quedan 4 unidades del S20.', [], false],
  [stock, 'Stock del S20 Rosa, 12.', [], false],
  [stock, 'Quedan cinco unidades del S20.', [], false],
  [stock, 'Quedan 20.', [], false],
  [stock, 'Hay stock del S20 y del X90.', [], false],
  [stock, 'El mínimo mayorista es de 5 unidades.', [original], false],
  [wholesale, 'El mínimo mayorista es de 5 unidades.', [], false],
  [wholesale, 'El mínimo mayorista es de 5 unidades.', [revised], false],
  [wholesale, 'El mínimo mayorista es de cinco unidades.', [revised], false],
  [wholesale, 'El mínimo mayorista es de treinta unidades.', [revised], false],
  [wholesale, 'El mínimo mayorista es de 5 unidades.', [original, revised], false],
  [wholesale, 'El mínimo mayorista es de 5 unidades. Quedan 5 unidades.', [original], false],
  [wholesale, 'El mínimo mayorista es de cinco unidades.', [original], true],
  [wholesale, 'El mínimo mayorista de perfumes es de 5 unidades.', [original], true],
  [wholesale, 'El mínimo mayorista de parlantes es de 5 unidades.', [original], false],
  [wholesale, 'El mínimo mayorista es de 6 unidades.', [revised], true],
  ['¿Cuál es el mínimo mayorista de parlantes?', 'El mínimo mayorista es de 5 unidades.', [original], false],
];
controls.forEach(([question, message, rules, allow], index) => {
  test('availability or wholesale minimum | ' + index, async () => {
    const result = await answerTurn({
      question, retrievalQuestion: question, products, sources: [], rules, history: [],
      memorySummary: 'El mínimo anterior era de 5 unidades.',
      catalogPriceIdentity: true, forceGeneration: true, model: 'codex-luna',
      generateCodex: async () => JSON.stringify({ message }),
    });
    assert.equal(result, allow ? message : null);
  });
});
