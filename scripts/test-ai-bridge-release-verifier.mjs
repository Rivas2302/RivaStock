import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

test('release verifier compares the signed package with the candidate source',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'riva-verify-source-test-'));
  try {
    const key=generateKeyPairSync('ed25519'),pem=key.publicKey.export({type:'spki',format:'pem'});
    const repo=join(dir,'repo'),source=join(repo,'bridge');
    const files={'package.json':JSON.stringify({name:'rivastock-ai-bridge',version:'2.4.34'}),
      'npm-shrinkwrap.json':'{}','.env.example':'EXAMPLE=1','README.md':'readme','tsconfig.json':'{}',
      'src/main.ts':'export const value=1;','windows/start.ps1':'exit 0'};
    await mkdir(join(source,'src'),{recursive:true});await mkdir(join(source,'windows'));
    for(const [path,content] of Object.entries(files)) await writeFile(join(source,path),content);
    const bytes=archive({...files,'windows/trusted-update-key.pem':pem});
    const payload=Buffer.from(JSON.stringify({version:'2.4.34',publishedAt:'2027-01-01T00:00:00Z',
      channel:'stable',packageUrl:'/downloads/rivastock-ai-bridge-2.4.34.tgz',bytes:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),minimumLauncherVersion:'2.0.0',minimumNodeVersion:'20.6.0',notes:'test'}));
    const manifest=join(dir,'manifest.json'),pkg=join(dir,'package.tgz'),pub=join(dir,'trusted.pem');
    await writeFile(manifest,JSON.stringify({schema:1,payload:payload.toString('base64'),signature:sign(null,payload,key.privateKey).toString('base64')}));
    await writeFile(pkg,bytes);await writeFile(pub,pem);
    assert.equal((await verifyRelease(manifest,pkg,pub,'2.4.34',source)).source_files_verified,7);
    const git=(...args)=>{
      const result=spawnSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true});
      assert.equal(result.status,0);return result.stdout.trim();
    };
    git('init');git('add','bridge');
    git('-c','user.name=Release test','-c','user.email=release@example.invalid','-c','commit.gpgsign=false','commit','--no-verify','-m','fixture');
    const commit=git('rev-parse','HEAD');
    const verifier=fileURLToPath(new URL('./verify-ai-bridge-release.mjs',import.meta.url));
    const cli=spawnSync(process.execPath,[verifier,manifest,pkg,pub,'2.4.34',source,commit],{encoding:'utf8',windowsHide:true});
    assert.equal(cli.status,0);assert.equal(JSON.parse(cli.stdout).source_commit,commit);
    await writeFile(join(source,'src/main.ts'),'export const value=2;');
    const dirty=spawnSync(process.execPath,[verifier,manifest,pkg,pub,'2.4.34',source,commit],{windowsHide:true});
    assert.equal(dirty.status,1);
    await assert.rejects(verifyRelease(manifest,pkg,pub,'2.4.34',source),/package_source_mismatch/);
    await writeFile(join(source,'src/main.ts'),files['src/main.ts']);
    await writeFile(join(source,'src/extra.ts'),'extra');
    await assert.rejects(verifyRelease(manifest,pkg,pub,'2.4.34',source),/package_file_list_mismatch/);
  } finally {await rm(dir,{recursive:true,force:true});}
});
