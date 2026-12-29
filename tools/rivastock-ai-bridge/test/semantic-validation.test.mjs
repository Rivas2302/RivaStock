import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runValidation } from './semantic-eval/validate-real.mjs';

async function run(invokeRunner) {
  const dir = await mkdtemp(join(tmpdir(), 'riva-validation-test-'));
  try {
    const result = await runValidation({ invokeRunner, outputDirectory:dir });
    const saved = JSON.parse(await readFile(join(result.runDirectory, 'summary.json'), 'utf8'));
    assert.deepEqual(saved, result.summary);
    return saved;
  } finally { await rm(dir, { recursive:true, force:true }); }
}

test('missing session blocks the full evaluation', async () => {
  const calls = [];
  const summary = await run(async args => { calls.push(args); return { exitCode:2, report:{ mode:'preflight_failed', reason:'bridge_home_missing' } }; });
  assert.equal(calls.length, 1);
  assert.equal(summary.status, 'blocked');
  assert.equal(summary.model_evaluated, 0);
  assert.equal(summary.preflight_reason, 'bridge_home_missing');
});

test('a provider response starts all cases and requires complete evidence', async () => {
  const calls = [];
  const summary = await run(async args => {
    calls.push(args);
    if (calls.length === 1) return { exitCode:1, report:{ mode:'real_provider', model_evaluated:1, execution_failed:false } };
    return { exitCode:0, report:{ mode:'real_provider', planned:24, evaluated:24, model_evaluated:23,
      deterministic_evaluated:1, model_pass_rate:1, pass_rate:1, critical_failures:[], empty_answers:[],
      results:Array.from({length:24},(_,i)=>({id:i ? `case-${i}` : 'contradictory-policy',
        path:i ? 'provider' : 'deterministic_guard', answer:'Respuesta de prueba'})), execution_failed:false } };
  });
  assert.deepEqual(calls[1], ['--limit','24','--progress']);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.integral_acceptance, false);
});

test('an empty response blocks acceptance even when the pass rate exceeds the threshold', async () => {
  let calls = 0;
  const summary = await run(async () => ++calls === 1
    ? { exitCode:0, report:{ mode:'real_provider', model_evaluated:1 } }
    : { exitCode:0, report:{ mode:'real_provider', planned:24, evaluated:24, model_evaluated:23,
      model_pass_rate:22/23, pass_rate:23/24, critical_failures:[], empty_answers:['more-options'],
      results:Array.from({length:24},(_,i)=>({answer:i ? 'Respuesta de prueba' : null})), execution_failed:false } });
  assert.equal(summary.status,'failed');
});

test('a partial report cannot be marked completed even with exit zero', async () => {
  let calls = 0;
  const summary = await run(async () => ++calls === 1
    ? { exitCode:0, report:{ mode:'real_provider', model_evaluated:1 } }
    : { exitCode:0, report:{ mode:'real_provider', planned:24, evaluated:1, model_evaluated:1, model_pass_rate:1, critical_failures:[] } });
  assert.equal(summary.status, 'failed');
});
