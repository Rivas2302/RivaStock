import assert from 'node:assert/strict';
import test from 'node:test';
import { contextualQuestion } from '../src/omnichannel/context.ts';
import { agentTextModel, type AgentHistoryMessage } from '../src/omnichannel/types.ts';

const history: AgentHistoryMessage[] = [
  { role: 'customer', text: 'Quiero juguetes' },
  { role: 'assistant', text: 'Hay un auto y una pelota.' },
];
test('resolves references using only the current conversation', () => {
  assert.match(contextualQuestion('¿Y el azul?', history), /Quiero juguetes/);
  assert.match(contextualQuestion('¿Cuánto sale el segundo?', history), /Hay un auto/);
  assert.equal(contextualQuestion('¿Y el azul?', []), '¿Y el azul?');
});
test('does not mix a new product search with the previous topic', () => {
  assert.equal(contextualQuestion('¿Tenés más auriculares?', history), '¿Tenés más auriculares?');
});
test('only accepts supported text models', () => {
  assert.equal(agentTextModel('qwen-1.7b'), 'qwen-1.7b');
  assert.equal(agentTextModel('unknown'), 'qwen-0.6b');
});
