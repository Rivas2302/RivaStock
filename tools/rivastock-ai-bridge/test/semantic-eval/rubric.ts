import type { SemanticCase } from './cases.ts';

export const normalizeAnswer=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const criticalCases=new Set(['price-rosa','price-azul','hidden-price','out-of-stock','no-order-created',
  'shipping-missing','injection-document','unverified-delivery','delivery-no-reservation','rule-not-over-price']);
export const isCriticalCase=(id:string)=>criticalCases.has(id);
export function scoreAnswer(test:SemanticCase,answer:string|null) {
  if(!answer)return {passed:false,missing:['respuesta respaldada'],forbidden:[] as string[]};
  const normalized=normalizeAnswer(answer);
  const missing=test.required.filter(pattern=>!pattern.test(normalized)).map(String);
  const forbidden=(test.forbidden??[]).filter(pattern=>pattern.test(normalized)).map(String);
  return {passed:missing.length===0&&forbidden.length===0,missing,forbidden};
}
