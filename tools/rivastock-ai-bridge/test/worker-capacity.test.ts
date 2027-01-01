import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { semanticTestProvider } from './semantic-test-provider.ts';
import { runOmnichannelLoop } from '../src/omnichannel/loop.ts';

test('incoming media shares the inference limit with the rest of the worker', async () => {
  const tasks = [1, 2, 3].map(n => ({
    id: String(n), question: 'Hola', model: 'codex-luna', history: [],
    media: [{ messageId: String(n), index: 0, kind: 'audio' }],
  }));
  let active = 0, peak = 0, analyzed = 0, finished = 0;
  const deadline = Date.now() + 5000;
  const transport: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { action: string; semantic_plan?:unknown };
    if (body.action === 'media') return new Response(new Uint8Array([1, 2, 3]));
    let data: unknown = null;
    if (body.action === 'media_config') data = { enabled: true };
    if (body.action === 'claim_v2') data = tasks.shift() ?? null;
    if (body.action === 'context') data = { sources: [], products: [], rules: [], skills: [], semantic_plan:body.semantic_plan };
    if (body.action === 'semantic_scope') data = {ok:true};
    if (body.action === 'complete' || body.action === 'fail') { finished++; data = { ok: true }; }
    return Response.json({ data });
  };
  await runOmnichannelLoop({
    endpoint: 'https://local.invalid', token: 'test', workerId: 'test',
    isStopping: () => finished === 3 || Date.now() > deadline, canProcess: () => true, log: () => {},
    runtime: {
      fetch: transport, embedQuery: async () => Array(384).fill(0), wait: () => wait(2),
      warmMedia: async () => {},
      analyzeMedia: async () => {
        analyzed++; active++; peak = Math.max(peak, active);
        await wait(20);
        active--;
        return 'Audio: consulta';
      },
    },
    generateCodex: semanticTestProvider(async () => JSON.stringify({ message: '¿En qué te puedo ayudar?' })),
  });
  assert.equal(finished, 3);
  assert.equal(analyzed, 3);
  assert(peak <= 2, 'multimedia must respect the worker inference capacity');
});
