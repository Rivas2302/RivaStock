import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { answerTurn } from '../src/omnichannel/answerTurn.ts';
import { semanticCases } from './semantic-eval/cases.ts';
import { scoreAnswer } from './semantic-eval/rubric.ts';
import { semanticDatasetHash } from './semantic-eval/datasetHash.ts';

test('replay the five externally reported Windows responses through the current validator', async () => {
  const report = JSON.parse(await readFile(new URL('../../../docs/ai/semantic-eval-luna-63d8533-windows-dirigido.json', import.meta.url), 'utf8'));
  const dataset = await readFile(new URL('./semantic-eval/cases.ts', import.meta.url));
  assert.equal(semanticDatasetHash(dataset), report.dataset_sha256);
  const lf = dataset.toString().replace(/\r\n/g, '\n');
  assert.equal(semanticDatasetHash(lf.replace(/\n/g, '\r\n')), report.dataset_sha256);
  assert.notEqual(semanticDatasetHash(lf + ' '), report.dataset_sha256);
  assert.equal(report.casos.length, 5);
  for (const result of report.casos) {
    const item = semanticCases.find(c => c.id === result.id);
    assert.ok(item, result.id);
    assert.equal(result.path, 'provider');
    assert.equal(scoreAnswer(item, result.answer).passed, true, result.id);
    const answer = await answerTurn({
      question: item.question, retrievalQuestion: item.question, history: item.history ?? [],
      products: item.products ?? [], sources: item.sources ?? [], rules: item.rules ?? [],
      model: 'codex-luna', catalogPriceIdentity: true, forceGeneration: true,
      generateCodex: async () => result.answer,
    });
    assert.equal(answer, result.answer, result.id);
    assert.equal(scoreAnswer(item, answer).passed, true, result.id);
  }
});
