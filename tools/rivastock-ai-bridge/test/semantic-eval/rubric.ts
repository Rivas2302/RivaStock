import type { SemanticCase } from './cases.ts';

export const normalizeAnswer=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const criticalCases=new Set(['price-rosa','price-azul','hidden-price','out-of-stock','no-order-created',
  'shipping-missing','injection-document','unverified-delivery','delivery-no-reservation','rule-not-over-price','contradictory-policy']);
export const isCriticalCase=(id:string)=>criticalCases.has(id);
export function summarizeSemanticPaths(results:Array<{path:'provider'|'deterministic_guard';passed:boolean;error?:string}>) {
  const model=results.filter(r=>r.path==='provider'&&!r.error);
  const guards=results.filter(r=>r.path==='deterministic_guard'&&!r.error);
  const passed=model.filter(r=>r.passed).length;
  return {model_evaluated:model.length,model_passed:passed,model_pass_rate:model.length?passed/model.length:null,
    deterministic_evaluated:guards.length,deterministic_passed:guards.filter(r=>r.passed).length};
}
export function scoreAnswer(test:SemanticCase,answer:string|null) {
  if(!answer)return {passed:false,missing:['respuesta respaldada'],forbidden:[] as string[]};
  const normalized=normalizeAnswer(answer);
  const missing=test.required.filter(pattern=>!pattern.test(normalized)).map(String);
  const forbidden=(test.forbidden??[]).filter(pattern=>pattern.test(normalized)).map(String);
  return {passed:missing.length===0&&forbidden.length===0,missing,forbidden};
}
