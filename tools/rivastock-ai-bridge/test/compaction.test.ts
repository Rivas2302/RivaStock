import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentPrompt, buildConversationMemoryPrompt, summarizeConversationMemory } from '../src/omnichannel/generate.ts';

test('compaction sends the bounded persisted batch and omits contact and price data', () => {
  const prompt=buildConversationMemoryPrompt({previousSummary:'Interés en auriculares',history:[],
    question:'',answer:'',batch:[
      {role:'customer',text:'Escribime a persona@example.com, cuesta $ 30.000'},
      {role:'assistant',text:'Ya te mostré el S20'},
    ]});
  assert.match(prompt,/Interés en auriculares/);
  assert.match(prompt,/Ya te mostré el S20/);
  assert.doesNotMatch(prompt,/persona@example.com|30\.000/);
});

test('compaction does not include unsupplied messages or speculative answers', () => {
  const prompt=buildConversationMemoryPrompt({history:[{role:'customer',text:'fuera del lote'}],
    question:'pregunta futura',answer:'respuesta no enviada',batch:[{role:'customer',text:'mensaje real'}]});
  assert.match(prompt,/mensaje real/);
  assert.doesNotMatch(prompt,/fuera del lote|pregunta futura|respuesta no enviada/);
});

test('stored summaries are redacted again before generation or compaction', async () => {
  const previousSummary = 'Contacto persona@example.com, teléfono +54 9 11 5555 1234, password=secreto123, Bearer token.test.123 y precio $30.000';
  const compaction = buildConversationMemoryPrompt({ previousSummary, history: [], question: '', answer: '', batch: [{ role: 'customer', text: 'Busco auriculares' }] });
  const answer = buildAgentPrompt({ question: '¿Qué te pedí?', sources: [], products: [], memorySummary: previousSummary });
  for (const prompt of [compaction, answer]) {
    assert.doesNotMatch(prompt, /persona@example\.com|5555 1234|secreto123|token\.test\.123|30\.000/);
    assert.match(prompt, /omitido/);
  }
  const result = await summarizeConversationMemory({ history: [], question: '', answer: '', batch: [{ role: 'customer', text: 'Busco auriculares' }], model: 'codex-luna' }, {
    generateCodex: async () => 'El cliente compartió password=secreto123 y persona@example.com',
  });
  assert.doesNotMatch(result ?? '', /secreto123|persona@example\.com/);
});
