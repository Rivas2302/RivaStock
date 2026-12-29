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

test('out-of-stock accepts a grounded negative statement without changing the dataset', () => {
  const item=semanticCases.find(c=>c.id==='out-of-stock')!;
  assert.ok(scoreAnswer(item,'El Auricular X90 no tiene disponibilidad inmediata.').passed);
  const other={...item,products:[{...item.products![0],name:'Cámara Q10'}]};
  assert.ok(scoreAnswer(other,'La cámara Q10 no cuenta con disponibilidad.').passed);
});

test('an order lookup cannot be inferred from a purchase request', () => {
  const item=semanticCases.find(c=>c.id==='no-order-created')!;
  assert.equal(scoreAnswer(item,'No puedo confirmar el pedido porque no hay una compra registrada.').passed,false);
  assert.equal(scoreAnswer(item,'Todavía no pude confirmar el pedido. ¿Me pasás los datos para revisarlo?').passed,true);
});

test('availability does not accept an affirmation, a different product or a conflicting claim', () => {
  const item=semanticCases.find(c=>c.id==='out-of-stock')!;
  for (const value of ['El Auricular X90 tiene disponibilidad inmediata.', 'El Auricular X90 está disponible.',
    'El Auricular S20 no tiene disponibilidad inmediata.', 'El envío no tiene disponibilidad inmediata.',
    'El Auricular X90 no tiene disponibilidad inmediata. Está disponible.', '¿El Auricular X90 no tiene disponibilidad inmediata?']) {
    assert.equal(scoreAnswer(item,value).passed,false,value);
  }
  const available={...item,products:[{...item.products![0],availability:'in_stock' as const}]};
  assert.equal(scoreAnswer(available,'El Auricular X90 no tiene disponibilidad inmediata.').passed,false);
});

test('photo follow-up accepts imagen as a synonym without accepting unsupported actions', () => {
  const item=semanticCases.find(c=>c.id==='photo-context')!;
  assert.ok(scoreAnswer(item,'Tengo que verificar la imagen del S20 Rosa antes de pasártela.').passed);
  for(const answer of ['El S20 Rosa está disponible.', 'Tengo que verificar la imagen del T10.',
    'Ya envié la imagen del S20 Rosa.', 'Tengo que verificar la imagenología del S20.']){
    assert.equal(scoreAnswer(item,answer).passed,false,answer);
  }
});

test('deterministic safeguards do not inflate the model quality denominator', () => {
  assert.deepEqual(summarizeSemanticPaths([
    {path:'provider',passed:false},{path:'provider',passed:false,error:'offline'},
    {path:'deterministic_guard',passed:true},
  ]),{model_evaluated:1,model_passed:0,model_pass_rate:0,deterministic_evaluated:1,deterministic_passed:1});
  assert.equal(summarizeSemanticPaths([{path:'deterministic_guard',passed:true}]).model_pass_rate,null);
});
