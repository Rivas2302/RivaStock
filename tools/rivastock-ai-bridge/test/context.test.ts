import assert from 'node:assert/strict';
import test from 'node:test';
import { contextualQuestion } from '../src/omnichannel/context.ts';
import { agentTextModel, type AgentHistoryMessage } from '../src/omnichannel/types.ts';
import { buildAgentPrompt, codexModelId } from '../src/omnichannel/generate.ts';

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
  assert.equal(agentTextModel('unknown'), 'codex-luna');
});

test('accepts Codex model choices and rejects unknown model IDs', () => {
  assert.equal(agentTextModel('codex-luna'), 'codex-luna');
  assert.equal(agentTextModel('codex-sol'), 'codex-sol');
  assert.equal(agentTextModel('codex-astra'), 'codex-astra');
});

test('maps Codex choices to supported model IDs and builds text-only prompts', () => {
  assert.equal(codexModelId('codex-luna'), 'gpt-6-luna');
  assert.equal(codexModelId('codex-sol'), 'gpt-6.1-sol');
  assert.equal(codexModelId('codex-astra'), 'gpt-6-astra');
  const prompt = buildAgentPrompt({ question:'¿Y el azul?', sources:[], products:[], history, model:'codex-luna' });
  assert.ok(prompt.includes('Quiero juguetes'));
  assert.ok(!prompt.includes('<|im_start|>'));
});
