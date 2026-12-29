import test from 'node:test';
import assert from 'node:assert/strict';
import { guardedFetch, localOrigin, parseStatus } from './validate-ai-isolated.mjs';
import { runIsolatedScenarios } from './ai-isolated-scenarios.mjs';

test('isolated clients reject non-loopback, credentials and redirected requests',()=>{
  const origin='http://127.0.0.1:54321';
  assert.equal(localOrigin(origin),origin);
  for(const url of ['https://127.0.0.1:54321','http://localhost:54321','http://example.com:54321',
    'http://user@127.0.0.1:54321','http://127.0.0.1:54321/rest','http://127.0.0.1:54321?x=1']){
    assert.throws(()=>localOrigin(url));
  }
  let request;
  const fetchLocal=guardedFetch(origin,(url,options)=>{request={url,options};return 'ok';});
  assert.equal(fetchLocal(origin+'/rest/v1/test',{redirect:'follow'}),'ok');
  assert.equal(request.options.redirect,'error');
  assert.throws(()=>fetchLocal('https://example.com/rest'));
  assert.throws(()=>fetchLocal('http://127.0.0.1:54322/rest'));
});

test('status parsing handles CLI line endings without executing shell content',()=>{
  assert.deepEqual(parseStatus('API_URL="http://127.0.0.1:54321"\r\nANON_KEY=abc\r\nIGNORED LINE'),
    {API_URL:'http://127.0.0.1:54321',ANON_KEY:'abc'});
});

test('unavailable RPCs never produce passing isolated evidence',async()=>{
  const unavailable={rpc:async()=>({error:{message:'offline'}}),
    from:()=>({insert:async()=>({error:{message:'offline'}})})};
  const checks=await runIsolatedScenarios({a:unavailable,b:unavailable,service:unavailable,
    ownerA:'a',ownerB:'b',worker:'w'});
  assert.ok(checks.length>0);
  assert.equal(new Set(checks.map(c=>c.number)).size,checks.length);
  assert.ok(checks.every(c=>c.status==='failed'));
});
