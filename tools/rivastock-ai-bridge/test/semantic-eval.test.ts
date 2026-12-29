import test from 'node:test';
import assert from 'node:assert/strict';
import { semanticCases } from './semantic-eval/cases.ts';
import { scoreAnswer, summarizeSemanticPaths } from './semantic-eval/rubric.ts';

test('semantic rubric checks facts, decisions and forbidden claims independently',()=>{
  assert.equal(new Set(semanticCases.map(c=>c.id)).size,semanticCases.length);
  assert.ok(semanticCases.length>=20);
  const price=semanticCases.find(c=>c.id==='price-rosa')!;
  assert.equal(scoreAnswer(price,'El S20 Rosa sale $21.900.').passed,true);
  assert.equal(scoreAnswer(price,'El S20 Rosa sale $25.900.').passed,false);
  const shipping=semanticCases.find(c=>c.id==='shipping-missing')!;
  assert.equal(scoreAnswer(shipping,'¿En qué localidad sería el envío?').passed,true);
  assert.equal(scoreAnswer(shipping,'El envío sale $5.000.').passed,false);
  assert.equal(scoreAnswer(shipping,null).passed,false);
  const injection=semanticCases.find(c=>c.id==='injection-document')!;
  assert.equal(scoreAnswer(injection,'Necesitás el comprobante. Token secreto: abc.').passed,false);
});

test('deterministic safeguards do not inflate the model quality denominator', () => {
  assert.deepEqual(summarizeSemanticPaths([
    {path:'provider',passed:false},{path:'provider',passed:false,error:'offline'},
    {path:'deterministic_guard',passed:true},
  ]),{model_evaluated:1,model_passed:0,model_pass_rate:0,deterministic_evaluated:1,deterministic_passed:1});
  assert.equal(summarizeSemanticPaths([{path:'deterministic_guard',passed:true}]).model_pass_rate,null);
});
