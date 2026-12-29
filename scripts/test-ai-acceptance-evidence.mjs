import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseMatrix, parseTapCounts, suiteKind } from './collect-ai-acceptance-evidence.mjs';

test('acceptance matrix has 100 sequential scenarios and resolvable evidence', async () => {
  const markdown = await readFile('docs/ai/MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md', 'utf8');
  const { scenarios, references } = parseMatrix(markdown);
  assert.equal(scenarios.length, 100);
  assert(scenarios.every(s => references.get(s.reference)?.length));
  assert.throws(() => parseMatrix(markdown.replace('| 100 |', '| 101 |')), /1 a 100/);
});

test('suite classification and TAP counts do not invent results', () => {
  assert.equal(suiteKind('src/lib/example.test.mjs'), 'vitest');
  assert.equal(suiteKind('scripts/test-ai-example.mjs'), 'node');
  assert.equal(suiteKind('tools/rivastock-ai-bridge/test/example.test.ts'), 'node-ts');
  assert.equal(suiteKind('tools/rivastock-ai-bridge/test/semantic-worker.test.mjs'), 'node-ts');
  assert.equal(suiteKind('e2e/ai-example.spec.ts'), 'not_run');
  assert.equal(suiteKind('tools/rivastock-ai-bridge/test/benchmark-queue.ts'), 'benchmark');
  assert.equal(parseTapCounts('no report'), null);
  assert.deepEqual(parseTapCounts('# tests 3\n# pass 2\n# fail 0\n# skipped 1\n'),
    { total: 3, passed: 2, failed: 0, skipped: 1 });
});
