import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentPrompt } from '../src/omnichannel/generate.ts';

test('business response instructions are included in the attention prompt', () => {
  const prompt = buildAgentPrompt({
    question: '¿Qué auriculares tenés?', sources: [], products: [], model: 'codex-luna',
    taskState: { response_profile: { mode: 'personalized', instructions: 'Hablá de vos y ofrecé comparar dos modelos.', revision: 3 } },
    rules: ['Preguntá si prefiere auriculares con cable.'],
  });
  assert.match(prompt, /Hablá de vos y ofrecé comparar dos modelos/);
  assert.match(prompt, /Preguntá si prefiere auriculares con cable/);
  assert.match(prompt, /personalizado seguí las instrucciones del administrador/);
  assert.match(prompt, /privacidad y datos comerciales verificados/);
});
