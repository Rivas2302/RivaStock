import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const source = await readFile(new URL('../public/downloads/rivastock-ai-bridge-updater.ps1', import.meta.url), 'utf8');
const verifier = source.match(/\$source = @'\r?\n([\s\S]*?)\r?\n'@/)[1];
test('legacy verifier rejects unsigned, tampered and downgrade packages before extraction', async () => {
  const work = await mkdtemp(join(tmpdir(),'bridge legacy test '));
  try {
    const {privateKey, publicKey} = generateKeyPairSync('ed25519');
    const bytes = Buffer.from('test fixture not an executable package');
    const file = join(work,'verify.mjs'), mock = join(work,'mock.mjs');
    await writeFile(file,verifier);
    for (const mode of ['valid','tampered','unsigned','downgrade','cross-origin']) {
      const payload = Buffer.from(JSON.stringify({
        version: mode === 'downgrade' ? '1.0.0' : '2.2.0',
        channel:'stable', minimumLauncherVersion:'2.0.0', minimumNodeVersion:'20.6.0',
        packageUrl: mode === 'cross-origin' ? 'https://example.invalid/a.tgz' : '/downloads/rivastock-ai-bridge-2.2.0.tgz',
        bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex'),
      }));
      const env = JSON.stringify({schema:1,payload:payload.toString('base64'),signature:mode==='unsigned'?'':sign(null,payload,privateKey).toString('base64')});
      const fixtures = {
        '/downloads/rivastock-ai-bridge-public-key.pem':Buffer.from(publicKey.export({type:'spki',format:'pem'})).toString('base64'),
        '/downloads/rivastock-ai-bridge-manifest.json':Buffer.from(env).toString('base64'),
        '/downloads/rivastock-ai-bridge-2.2.0.tgz':(mode==='tampered'?Buffer.alloc(bytes.length):bytes).toString('base64'),
      };
      await writeFile(mock, 'const fixtures='+JSON.stringify(fixtures)+';\nglobalThis.fetch=async (url,options)=>{if(url.origin!=="https://release.example"||options.redirect!=="error"||!fixtures[url.pathname])throw Error();return new Response(Buffer.from(fixtures[url.pathname],"base64"));};');
      const archive=join(work,mode+'.tgz'), key=join(work,mode+'.pem');
      const result=spawnSync(process.execPath,['--import',pathToFileURL(mock).href,file,'https://release.example','1.4.4',archive,key],{windowsHide:true,encoding:'utf8'});
      assert.equal(result.status,mode==='valid'?0:1,mode);
      if(mode==='valid')assert.deepEqual(await readFile(archive),bytes);
      else await assert.rejects(readFile(archive),{code:'ENOENT'});
    }
    assert.doesNotMatch(source,/Stop-Process|Get-BridgeWorkerProcesses/);
  } finally { await rm(work,{recursive:true,force:true}); }
});
