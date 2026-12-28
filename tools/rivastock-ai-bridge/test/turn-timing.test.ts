import test from 'node:test';
import assert from 'node:assert/strict';
import { TurnTiming } from '../src/omnichannel/turnTiming.ts';

test('stage timings are recorded even when work fails', async () => {
  let time = 0;
  const timing = new TurnTiming(() => time);
  await timing.measure('memory', async () => { time += 5; });
  await assert.rejects(timing.measure('generation', async () => { time += 10; throw new Error('failed'); }));
  assert.deepEqual(timing.report(), { total_ms: 15, stages_ms: { memory: 5, generation: 10 } });
});
