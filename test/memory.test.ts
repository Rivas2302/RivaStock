import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentPrompt, buildConversationMemoryPrompt, summarizeConversationMemory } from '../src/omnichannel/generate.ts';
import type { AgentHistoryMessage } from '../src/omnichannel/types.ts';

const history: AgentHistoryMessage[] = [
  { role: 'customer', text: 'Busco auriculares cómodos para trabajar.' },
  { role: 'assistant', text: '¿Preferís vincha o in-ear?' },
  { role: 'customer', text: 'Vincha, y que sean negros.' },
  { role: 'assistant', text: 'Ya te mostré dos modelos.' },
];

test('agent prompt uses a bounded summary only as conversational context', () => {
  const prompt = buildAgentPrompt({ question: '¿Tenés otros?', sources: [], products: [], history, model: 'codex-luna',
    memorySummary: 'Busca auriculares de vincha negros. Ya vio dos modelos y falta elegir.' });
  assert.match(prompt, /MEMORIA RESUMIDA DE ESTA CONVERSACIÓN/);
  assert.match(prompt, /no fuente de precios ni stock/);
  assert.match(prompt, /Ya vio dos modelos/);
});

test('memory prompt preserves pending context and redacts contact and address values', () => {
  const prompt = buildConversationMemoryPrompt({ history, question: 'Mi correo es kevin@example.com y la entrega va a Av. Siempre 742.',
    answer: 'Perfecto, confirmo el modelo antes de seguir.', model: 'codex-luna' });
  assert.match(prompt, /preguntas o acciones que siguen pendientes/);
  assert.doesNotMatch(prompt, /kevin@example.com/i);
  assert.doesNotMatch(prompt, /Av\. Siempre 742/i);
  assert.match(prompt, /datos de envío omitidos/);
});

test('memory summarization uses the configured Codex model and bounds the result', async () => {
  let seen = '';
  const summary = await summarizeConversationMemory({ previousSummary: 'Ya consultó opciones.',
    history, question: '¿Cuál era el negro?', answer: 'El modelo que mencionamos tiene $12.000 y sigue disponible.',
    model: 'codex-sol' }, { generateCodex: async ({ prompt, model }) => {
      seen = prompt;
      assert.equal(model, 'gpt-6.1-sol');
      return '• Busca auriculares de vincha negros por $12.000. • Ya vio dos opciones. • Quedan 4 unidades.';
    } });
  assert.match(seen, /No guardes precios/);
  assert.equal(summary, '• Busca auriculares de vincha negros por [precio omitido]. • Ya vio dos opciones. • [disponibilidad omitida].');
});
