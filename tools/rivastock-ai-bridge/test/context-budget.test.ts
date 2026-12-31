import test from 'node:test';
import assert from 'node:assert/strict';
import { mandatoryRules } from '../src/omnichannel/contextBudget.ts';

test('all approved rules survive beyond the previous forty-rule limit', () => {
  const rules = Array.from({ length: 45 }, (_, i) => 'Política ' + i);
  assert.deepEqual(mandatoryRules(rules), rules);
  assert.equal(mandatoryRules(rules).at(-1), 'Política 44');
});

test('oversized or invalid mandatory rules stop generation instead of truncating', () => {
  assert.throws(() => mandatoryRules(['á'.repeat(20)], 20), /exceden/);
  assert.throws(() => mandatoryRules(['x'.repeat(1201)]), /inválida/);
  assert.throws(() => mandatoryRules(['']), /inválida/);
  assert.throws(() => mandatoryRules([], 0), /inválido/);
  assert.deepEqual(mandatoryRules([], 2), []);
});

import { selectContextItems } from '../src/omnichannel/contextBudget.ts';

test('optional context is selected whole and reports omissions', () => {
  const result = selectContextItems(['á'.repeat(20), 'S20', 'P9'], 13);
  assert.deepEqual(result.selected, ['S20', 'P9']);
  assert.equal(result.omitted, 1);
  assert.ok(result.bytes <= 13);
});
