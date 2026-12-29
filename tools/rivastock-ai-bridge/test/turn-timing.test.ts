import test from 'node:test';
import assert from 'node:assert/strict';
import { TurnTiming } from '../src/omnichannel/turnTiming.ts';

test('repeated stages accumulate and negative durations are clamped', async () => {
  let time = 0;
  const timing = new TurnTiming(() => time);
  await timing.measure('provider', async () => { time += 4; });
  await timing.measure('provider', async () => { time += 7; });
  timing.record('queue', 3);
  timing.record('queue', -2);
  assert.deepEqual(timing.report(), { total_ms: 11, stages_ms: { provider: 11, queue: 3 } });
});

test('stage timings are recorded even when work fails', async () => {
  let time = 0;
  const timing = new TurnTiming(() => time);
  await timing.measure('memory', async () => { time += 5; });
  await assert.rejects(timing.measure('generation', async () => { time += 10; throw new Error('failed'); }));
  assert.deepEqual(timing.report(), { total_ms: 15, stages_ms: { memory: 5, generation: 10 } });
});
