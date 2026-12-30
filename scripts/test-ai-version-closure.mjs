import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { promisify } from 'node:util';
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { runSupervisor, sendControl } from '../tools/rivastock-ai-bridge/windows/bridge-launcher.mjs';

// Exercise the real supervisor, signed manifest, package preparation and
// process lifecycle in a temporary installation. Workers and releases are
// deliberately synthetic. No Windows startup settings or remote services are used.
const previous='2.4.2', candidate='2.4.31';
const filename=fileURLToPath(import.meta.url);
const bridgeModules=fileURLToPath(new URL('../tools/rivastock-ai-bridge/node_modules',import.meta.url));
const execute=promisify(execFile);
const exists=async p=>{try{await access(p);return true;}catch{return false;}};
const json=async p=>{try{return JSON.parse(await readFile(p,'utf8'));}catch{return null;}};
const put=async(p,value)=>{await mkdir(dirname(p),{recursive:true});await writeFile(p,JSON.stringify(value));};

async function npmCli() {
  const bin=dirname(process.execPath);
  const paths=[process.env.npm_execpath,join(bin,'node_modules/npm/bin/npm-cli.js'),
    join(bin,'../lib/node_modules/npm/bin/npm-cli.js'),
    process.env.APPDATA&&join(process.env.APPDATA,'npm/node_modules/npm/bin/npm-cli.js')];
  for(const part of (process.env.PATH??'').split(delimiter)) {
    try {const path=await realpath(join(part,'npm'));if(path.endsWith('npm-cli.js')) paths.push(path);}catch{}
  }
  for(const path of paths) if(path?.endsWith('npm-cli.js')&&await exists(path)) return path;
  throw new Error('npm_cli_missing');
}

function archive(files) {
  const chunks=[];
  for(const [name,content] of Object.entries(files)) {
    const bytes=Buffer.from(content),header=Buffer.alloc(512);
    header.write('package/'+name,0,100);
    header.write(bytes.length.toString(8).padStart(11,'0')+'\0',124,12);
    header.fill(32,148,156);header.write('0',156,1);
    const sum=header.reduce((a,b)=>a+b,0);
    header.write(sum.toString(8).padStart(6,'0')+'\0 ',148,8);
    chunks.push(header,bytes,Buffer.alloc((512-bytes.length%512)%512));
  }
  return gzipSync(Buffer.concat([...chunks,Buffer.alloc(1024)]));
}

function workerSource(version,behavior) {
  return `import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
const event=type=>appendFileSync(join(process.env.AI_BRIDGE_WORKSPACE_DIR,'events.jsonl'),JSON.stringify({version:'${version}',type})+'\\n');
event('started');
process.on('disconnect',()=>process.exit(0));
process.on('message',m=>{if(m?.type==='bridge-quiesce'){event('drained');process.exit(0);}});
${behavior==='offline'?"process.exit(75);":`process.send?.({type:'bridge-ready'});\n${behavior==='failed'?'setTimeout(()=>process.exit(1),100);':'setInterval(()=>{},1000);'}`}
`;
}

async function waitUntil(work,timeout=50000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {const result=await work();if(result)return result;await delay(100);}
  throw new Error('scenario_timeout');
}

async function scenario(mode) {
  const cli=await npmCli();
  const temp=await mkdtemp(join(tmpdir(),'riva-version-closure-'));
  const root=join(temp,'install'),state=join(temp,'state'),workspace=join(state,'workspace');
  const old=join(root,'versions',previous);
  const active=join(root,'active.json');
  let supervisor;
  const originalFetch=globalThis.fetch;
  const pkg={name:'rivastock-ai-bridge',version:candidate,type:'module'};
  const lock={name:pkg.name,version:candidate,lockfileVersion:3,requires:true,
    packages:{'':{name:pkg.name,version:candidate}}};
  const bytes=archive({'package.json':JSON.stringify(pkg),'npm-shrinkwrap.json':JSON.stringify(lock),
    'src/index.ts':workerSource(candidate,mode),'src/types.ts':'export const fixture = true;\n'});
  const manifest={version:candidate,publishedAt:'2026-12-30T00:00:00Z',channel:'stable',
    packageUrl:'/downloads/rivastock-ai-bridge-'+candidate+'.tgz',bytes:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),minimumLauncherVersion:'2.0.0',
    minimumNodeVersion:'20.6.0',notes:'Fixture aislada'};
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const payload=Buffer.from(JSON.stringify(manifest));
  const envelope={schema:1,payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')};
  let downloads=0,reservations=0;
  try {
    await mkdir(join(old,'src'),{recursive:true});await mkdir(workspace,{recursive:true});
    await mkdir(join(root,'launcher'),{recursive:true});
    await symlink(bridgeModules,join(root,'node_modules'),'junction');
    await put(join(old,'package.json'),{...pkg,version:previous});
    await writeFile(join(old,'src/index.ts'),workerSource(previous,'healthy'));
    await writeFile(join(root,'launcher/trusted-update-key.pem'),publicKey.export({type:'spki',format:'pem'}));
    await writeFile(join(state,'bridge.env'),[
      'AI_BRIDGE_ENDPOINT=https://bridge.invalid/endpoint','AI_BRIDGE_TOKEN=fixture-only',
      'AI_BRIDGE_WORKER_ID=10000000-0000-4000-8000-000000000001',
      'AI_BRIDGE_UPDATE_MANIFEST_URL=https://updates.invalid/downloads/rivastock-ai-bridge-manifest.json',
    ].join('\n'));
    await put(active,mode==='interrupted'
      ?{current:candidate,previous,pending:{previous}}:{current:previous,previous:null,pending:null});
    await put(join(state,'settings.json'),{profile:'balanced',autoUpdate:false,paused:false});
    if(mode!=='interrupted') await sendControl('update',undefined,state);
    // npm preparation has no dependencies or lifecycle scripts and is offline.
    process.env.npm_execpath=cli;process.env.npm_config_offline='true';
    process.env.npm_config_userconfig=join(temp,'empty-npmrc');
    process.env.npm_config_globalconfig=join(temp,'empty-global-npmrc');
    await writeFile(process.env.npm_config_userconfig,'');await writeFile(process.env.npm_config_globalconfig,'');
    globalThis.fetch=async(input,init={})=>{
      const url=new URL(String(input));
      if(url.href==='https://updates.invalid/downloads/rivastock-ai-bridge-manifest.json')
        return Response.json(envelope);
      if(url.href==='https://updates.invalid'+manifest.packageUrl) {
        downloads++;return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
      }
      if(url.href==='https://bridge.invalid/endpoint') {
        const action=JSON.parse(init.body).action;
        if(action==='worker_update_prepare'){reservations++;return Response.json({data:{ready:true}});}
        if(action==='worker_bridge_control')return Response.json({});
      }
      throw new Error('external_request_blocked');
    };
    supervisor=runSupervisor(root,state);
    // Attach immediately so an early failure is observed during polling.
    let supervisorError=null;
    supervisor.catch(error=>{supervisorError=error;});
    const result=await waitUntil(async()=>{
      if(supervisorError) throw supervisorError;
      const pointer=await json(active),status=await json(join(state,'status.json'));
      const history=await json(join(state,'update-history.json'));
      let events=[];
      try {events=(await readFile(join(workspace,'events.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);}catch{}
      const started=version=>events.some(e=>e.version===version&&e.type==='started');
      if(mode==='interrupted') return status?.state==='connected'&&status.version===previous&&started(previous)
        ?{pointer,history,events}:null;
      if(mode==='healthy') return history?.some(x=>x.version===candidate&&x.result==='installed')
        &&pointer?.current===candidate&&pointer.pending===null?{pointer,history,events}:null;
      if(mode==='failed') return history?.some(x=>x.version===candidate&&x.result==='rolled_back')
        &&pointer?.current===previous&&pointer.pending===null&&status?.state==='connected'
        &&status.version===previous&&started(candidate)?{pointer,history,events}:null;
      if(mode==='offline') return pointer?.current===previous&&pointer.pending===null
        &&status?.state==='connected'&&status.version===previous&&started(candidate)?{pointer,history,events}:null;
      return null;
    });
    if(mode==='interrupted') {assert.equal(downloads,0);assert.equal(reservations,0);
      assert.ok(!result.events.some(e=>e.version===candidate));}
    else {assert.equal(downloads,1);assert.equal(reservations,1);}
    if(mode==='healthy') {assert.equal(result.pointer.previous,previous);
      assert.ok(result.events.some(e=>e.version===previous&&e.type==='drained'));}
    else assert.equal(result.pointer.current,previous);
    await sendControl('stop',undefined,state);
    await supervisor;supervisor=null;
    assert.equal((await json(join(state,'status.json')))?.state,'stopped');
    assert.equal(await exists(join(state,'supervisor.lock')),false);
  } finally {
    if(supervisor) {
      await sendControl('stop',undefined,state).catch(()=>{});
      await Promise.race([supervisor.catch(()=>{}),delay(12000)]);
    }
    globalThis.fetch=originalFetch;
    await rm(temp,{recursive:true,force:true,maxRetries:3,retryDelay:200});
  }
}

if(process.argv[2]==='--scenario') {
  await scenario(process.argv[3]);
} else {
  for(const mode of ['healthy','failed','offline','interrupted']) {
    test('isolated supervisor version lifecycle: '+mode,{timeout:85000},async()=>{
      // The supervisor and all of its children receive a minimal environment.
      const env=Object.fromEntries(['PATH','Path','SystemRoot','WINDIR','ComSpec','PATHEXT','SystemDrive','TEMP','TMP',
        'HOME','USERPROFILE','APPDATA','LOCALAPPDATA','npm_execpath'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]));
      const result=await execute(process.execPath,[filename,'--scenario',mode],{env,timeout:75000,windowsHide:true,maxBuffer:1024*1024});
      assert.equal(result.stderr,'');
    });
  }
}
