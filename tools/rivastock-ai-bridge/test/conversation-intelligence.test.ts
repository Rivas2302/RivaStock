import test from 'node:test';
import assert from 'node:assert/strict';
import { contextualQuestion } from '../src/omnichannel/context.ts';
import { buildAgentPrompt } from '../src/omnichannel/generate.ts';

test('delivery details and short confirmations retain the pending conversation', () => {
  const history = [
    { role: 'customer' as const, text: 'Me gusta el S20' },
    { role: 'assistant' as const, text: '¿A qué dirección sería el envío?' },
    { role: 'customer' as const, text: '444 n232 entre 405/407' },
  ];
  const query = contextualQuestion(history[2].text, history);
  assert.match(query, /S20/);
  assert.match(query, /dirección sería el envío/);
  assert.match(contextualQuestion('Dale', history.slice(0, 2)), /S20/);
  assert.equal(contextualQuestion('Tenés juguetes?', history), 'Tenés juguetes?');
});

test('Codex prompt includes recent turns and distinguishes delivery from photos', () => {
  const history = Array.from({ length: 24 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'customer' as const, text: 'turno-' + i }));
  const prompt = buildAgentPrompt({ question: '¿Me podés mandar el S20?', sources: [], products: [], history, model: 'codex-luna' });
  assert.match(prompt, /turno-0/);
  assert.match(prompt, /domicilio/);
  assert.match(prompt, /No afirmes que se creó un pedido/);
});
