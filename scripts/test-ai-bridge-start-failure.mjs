import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('a real worker exits and releases its lock when startup is rejected',{timeout:30000},async()=>{
  const temp=await mkdtemp(join(tmpdir(),'riva-worker-start-failure-'));
  const worker=fileURLToPath(new URL('../tools/rivastock-ai-bridge/',import.meta.url));
  const transport=pathToFileURL(fileURLToPath(new URL('./fixtures/ai-bridge-windows-transport.mjs',import.meta.url))).href;
  let child,timer;
  try {
    await mkdir(join(temp,'profile'));
    const env=Object.fromEntries(['PATH','Path','SystemRoot','WINDIR','ComSpec','PATHEXT','TEMP','TMP']
      .flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]));
    Object.assign(env,{HOME:join(temp,'profile'),USERPROFILE:join(temp,'profile'),RIVA_CERT_DATA:temp,
      RIVA_CERT_FAIL_START:'1',NODE_OPTIONS:'--import='+transport,
      AI_BRIDGE_ENDPOINT:'https://bridge.invalid/endpoint',
      AI_BRIDGE_TOKEN:'fixture-token-00000000000000000000000000000000',
      AI_BRIDGE_WORKER_ID:'10000000-0000-4000-8000-000000000001'});
    child=spawn(process.execPath,['--import','tsx','src/index.ts'],
      {cwd:worker,env,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
    let ready=false;
    child.on('message',m=>{if(m?.type==='bridge-ready') ready=true;});
    child.stdout.resume();child.stderr.resume();
    const code=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('worker_did_not_exit'));},15000);
      child.once('error',reject);child.once('exit',resolve);
    });
    assert.equal(code,1);assert.equal(ready,false);
    const events=(await readFile(join(temp,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(events.some(e=>e.action==='worker_start'));
    assert.equal(existsSync(join(temp,'profile','.rivastock-ai-bridge','worker.lock')),false);
  } finally {
    clearTimeout(timer);
    if(child?.exitCode===null) child.kill('SIGKILL');
    await rm(temp,{recursive:true,force:true,maxRetries:3,retryDelay:200});
  }
});
