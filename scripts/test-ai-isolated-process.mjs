import test from 'node:test';
import assert from 'node:assert/strict';
import { runBoundedProcess } from './ai-isolated-process.mjs';

test('bounded process preserves output and exit status', async () => {
  const result=await runBoundedProcess(process.execPath,['-e',"process.stdout.write('ok');process.exitCode=3"],{timeout:10000});
  assert.equal(result.stdout,'ok');
  assert.equal(result.status,3);
});

test('bounded process terminates on timeout and excessive output', async () => {
  const timed=await runBoundedProcess(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:250});
  assert.equal(timed.error.code,'ETIMEDOUT');
  const large=await runBoundedProcess(process.execPath,['-e',"process.stdout.write('x'.repeat(10000))"],{timeout:10000,maxBytes:100});
  assert.equal(large.error.code,'ENOBUFS');
});
