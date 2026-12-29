import test from 'node:test';
import assert from 'node:assert/strict';
import { reportProviderUsage } from '../src/omnichannel/providerUsage.ts';

const usage = { input_tokens: 120, cached_input_tokens: 30, cache_write_input_tokens: 5,
  output_tokens: 24, reasoning_output_tokens: 12 };

test('usage forwards only provider counters and ignores malformed data', () => {
  const reports: unknown[] = [];
  reportProviderUsage({ ...usage, prompt: 'private' }, x => reports.push(x));
  for (const invalid of [null, {}, { ...usage, input_tokens: -1 }, { ...usage, output_tokens: 1.5 },
    { ...usage, reasoning_output_tokens: Infinity }]) reportProviderUsage(invalid, x => reports.push(x));
  assert.deepEqual(reports, [usage]);
  assert.doesNotThrow(() => reportProviderUsage(usage, () => { throw new Error('logging failed'); }));
});
