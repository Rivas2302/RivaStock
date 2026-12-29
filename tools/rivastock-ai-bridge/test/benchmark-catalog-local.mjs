import { performance } from 'node:perf_hooks';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';

// Local benchmark using an in-process stub. It never invokes a provider.
const product = { id:'41111111-1111-4111-8111-111111111111', name:'Auricular S20 Rosa',
  category:'Auriculares', description:'Bluetooth', availability:'in_stock', price:21900 };
const question = '¿Cuánto sale el Auricular S20 Rosa?';
const input = { question, retrievalQuestion:question, history:[], sources:[], products:[product],
  model:'codex-luna', catalogPriceIdentity:true };
const notice = 'Te puedo ofrecer estas opciones:\n• Auricular S20 Rosa · $ 21.900 (disponible)';
async function measure({ taskState, forceGeneration = false, expectedCalls = 0 }) {
  let calls = 0;
  const samples = [];
  for (let i = 0; i < 1000; i++) {
    const start = performance.now();
    const answer = await answerTurn({ ...input, forceGeneration, taskState,
      generateCodex:async () => { calls++; return `[[PRODUCTO:${product.id}]]`; } });
    if (!answer?.includes('$21.900')) throw new Error('Catalog answer mismatch');
    samples.push(performance.now() - start);
  }
  if (calls !== expectedCalls) throw new Error('Unexpected provider call count');
  samples.sort((a,b) => a-b);
  const percentile = p => Number(samples[Math.ceil(samples.length*p)-1].toFixed(3));
  return { samples:samples.length, simulated_provider_calls:calls, p50_ms:percentile(.5), p95_ms:percentile(.95) };
}
console.log(JSON.stringify({ mode:'local_stub',
  without_state:await measure({}), empty_state:await measure({taskState:{}}),
  catalog_notice:await measure({taskState:{search_notice:notice}}),
  additional_context:await measure({taskState:{search_notice:notice,query:'otro'},expectedCalls:1000}),
  forced:await measure({forceGeneration:true,expectedCalls:1000}), real_provider_measured:false }, null, 2));
