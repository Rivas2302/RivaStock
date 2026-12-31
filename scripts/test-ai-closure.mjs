import test from 'node:test';
import assert from 'node:assert/strict';
import { distribution, summarizeSemanticReport, compareSemanticReports, publicSummary } from './ai-closure-metrics.mjs';
import { runIsolatedLuna } from './ai-isolated-luna.mjs';
import { runDirectedClosure } from './ai-isolated-closure.mjs';

const usage={input_tokens:100,cached_input_tokens:20,cache_write_input_tokens:0,output_tokens:10,reasoning_output_tokens:4};
const fixture=()=>({mode:'real_provider',model:'gpt-6-luna',effort:'xhigh',dataset_sha256:'a'.repeat(64),
  critical_failures:[],results:[
    {id:'one',repetition:1,path:'provider',passed:true,answer:'private answer',latency_ms:120,provider_ms:100,usage},
    {id:'two',repetition:1,path:'provider',passed:true,answer:'another private answer',latency_ms:240,provider_ms:200,usage},
    {id:'guard',repetition:1,path:'deterministic_guard',passed:true,answer:'private guard',latency_ms:1,provider_ms:null,usage:null},
  ]});

test('percentiles exclude absent measurements and keep real zero',()=>{
  assert.deepEqual(distribution([null,undefined,0,10,20,NaN]),{samples:3,p50:10,p95:20,min:0,max:20});
  assert.equal(distribution([]).p95,null);
});
test('reports separate provider, guard and missing tokens without exposing responses',()=>{
  const summary=summarizeSemanticReport(fixture()), pub=publicSummary(summary);
  assert.equal(pub.model_samples,2);assert.equal(pub.deterministic_samples,1);
  assert.equal(pub.latency_ms.provider.p50,100);assert.equal(pub.token_usage.totals.input_tokens,200);
  assert.doesNotMatch(JSON.stringify(pub),/private|pairing/);
  const partial=fixture();partial.results[0].usage=null;
  assert.equal(summarizeSemanticReport(partial).token_usage.reported_samples,1);
});
test('comparisons require matching cases, paths and model',()=>{
  const a=summarizeSemanticReport(fixture()),b=summarizeSemanticReport(fixture());
  assert.equal(compareSemanticReports(a,b).provider_p50_change_pct,0);
  const changed=fixture();changed.results[0].id='different';
  assert.equal(compareSemanticReports(a,summarizeSemanticReport(changed)).status,'not_comparable');
  const failed=fixture();failed.results[0].answer='';
  assert.equal(compareSemanticReports(a,summarizeSemanticReport(failed)).status,'not_comparable');
  const missing=fixture();missing.results[0].usage=null;
  assert.equal(compareSemanticReports(a,summarizeSemanticReport(missing)).token_change_pct,null);
});
test('invalid or duplicate evidence is rejected',()=>{
  const wrong=fixture();wrong.effort='low';assert.throws(()=>summarizeSemanticReport(wrong));
  const duplicate=fixture();duplicate.results.push(duplicate.results[0]);
  assert.throws(()=>summarizeSemanticReport(duplicate));
});
test('a missing authorized home never invokes the worker or provider',async()=>{
  const result=await runIsolatedLuna({home:null,service:{},client:{},worker:'unused',directed:true});
  assert.equal(result.status,'blocked');assert.equal(result.reason,'bridge_home_missing');
});
test('failed isolated setup cannot produce a passing directed closure',async()=>{
  const unavailable={rpc:async()=>({error:{message:'unavailable'}})};
  const result=await runDirectedClosure({service:unavailable,first:{client:unavailable},
    second:{client:unavailable,owner:'test'},worker:'test',home:null});
  assert.equal(result.status,'failed');assert.equal(result.reversal.status,'failed');
  assert.equal(result.worker_luna.status,'blocked');
});
