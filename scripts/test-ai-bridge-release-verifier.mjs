import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { verifyRelease } from './verify-ai-bridge-release.mjs';

function archive(files) {
  const chunks=[];
  for(const [name,content] of Object.entries(files)) {
    const bytes=Buffer.from(content),header=Buffer.alloc(512);
    header.write('package/'+name,0,100);
    header.write(bytes.length.toString(8).padStart(11,'0')+'\0',124,12);
    header.fill(32,148,156);header.write('0',156,1);
    header.write(header.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148,8);
    chunks.push(header,bytes,Buffer.alloc((512-bytes.length%512)%512));
  }
  return gzipSync(Buffer.concat([...chunks,Buffer.alloc(1024)]));
}
test('release verifier pins the trusted key and rejects tampering',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'riva-verify-test-'));
  try {
    const key=generateKeyPairSync('ed25519'),other=generateKeyPairSync('ed25519');
    const pem=key.publicKey.export({type:'spki',format:'pem'});
    const bytes=archive({'package.json':JSON.stringify({name:'rivastock-ai-bridge',version:'2.4.31'}),
      'windows/trusted-update-key.pem':pem});
    const payload=Buffer.from(JSON.stringify({version:'2.4.31',publishedAt:'2026-12-30T00:00:00Z',
      channel:'stable',packageUrl:'/downloads/rivastock-ai-bridge-2.4.31.tgz',bytes:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),minimumLauncherVersion:'2.0.0',
      minimumNodeVersion:'20.6.0',notes:'test'}));
    const manifest=join(dir,'manifest.json'),pkg=join(dir,'package.tgz'),pub=join(dir,'trusted.pem');
    await writeFile(manifest,JSON.stringify({schema:1,payload:payload.toString('base64'),
      signature:sign(null,payload,key.privateKey).toString('base64')}));
    await writeFile(pkg,bytes);await writeFile(pub,pem);
    assert.equal((await verifyRelease(manifest,pkg,pub,'2.4.31')).status,'passed');
    await assert.rejects(verifyRelease(manifest,pkg,pub,'2.4.30'),/version_mismatch/);
    await writeFile(pkg,Buffer.from('tampered'));
    await assert.rejects(verifyRelease(manifest,pkg,pub,'2.4.31'));
    await writeFile(pkg,bytes);
    await writeFile(pub,other.publicKey.export({type:'spki',format:'pem'}));
    await assert.rejects(verifyRelease(manifest,pkg,pub,'2.4.31'));
  } finally {await rm(dir,{recursive:true,force:true});}
});
