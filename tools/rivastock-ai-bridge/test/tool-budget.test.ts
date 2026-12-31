import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolBudget } from '../src/mcp/toolBudget.ts';

test('tool budget limits simultaneous and total calls and releases each slot once', () => {
  const budget = createToolBudget({ calls: 3, concurrent: 1, now: () => 0 });
  const first = budget.acquire();
  assert.equal(first.ok, true);
  assert.deepEqual(budget.acquire(), { ok: false, reason: 'concurrency' });
  if (!first.ok) throw new Error('Missing permit');
  first.release(); first.release();
  for (let i = 0; i < 2; i++) {
    const permit = budget.acquire();
    assert.equal(permit.ok, true);
    if (permit.ok) permit.release();
  }
  assert.deepEqual(budget.acquire(), { ok: false, reason: 'total' });
});

test('tool budget expires even when slots are available', () => {
  let time = 100;
  const budget = createToolBudget({ durationMs: 10, now: () => time });
  time = 110;
  assert.deepEqual(budget.acquire(), { ok: false, reason: 'time' });
  assert.throws(() => createToolBudget({ calls: 0 }));
  assert.throws(() => createToolBudget({ concurrent: 1.5 }));
});
