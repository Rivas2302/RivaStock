import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConversationMemoryPrompt } from '../src/omnichannel/generate.ts';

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
