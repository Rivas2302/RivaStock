// Rehearse actual packed Bridge versions with an ephemeral signing key.
// Windows startup shortcuts are touched only on a GitHub-hosted disposable runner.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { installFromDirectory, runSupervisor, sendControl, uninstall } from '../tools/rivastock-ai-bridge/windows/bridge-launcher.mjs';
import { extractPackage, verifyManifest, verifyPackage } from '../tools/rivastock-ai-bridge/windows/update-core.mjs';

const repo=fileURLToPath(new URL('..',import.meta.url));
const baseline='9642728167cfaec08c5e5de7cf86a21d39dd6b6f';
const hosted=process.argv.includes('--github-hosted');
if(hosted&&(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true'
  ||process.env.RUNNER_ENVIRONMENT!=='github-hosted')) throw new Error('hosted_windows_required');
if(!hosted&&!process.argv.includes('--local')) throw new Error('explicit_test_mode_required');

const json=async p=>{try{return JSON.parse(await readFile(p,'utf8'));}catch{return null;}};
const wait=async(fn,ms=360000)=>{
  const end=Date.now()+ms;
  while(Date.now()<end){const value=await fn();if(value)return value;await delay(500);}
  throw new Error('lifecycle_timeout');
};
const stage=(name,exe,args,options={})=>{
  const p=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout:900000,maxBuffer:8*1024*1024,...options});
  if(p.error||p.status!==0) {
    const code=(p.stderr??'').match(/\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EINTEGRITY|EACCES|EPERM|ENOSPC|ENOTCACHED|ERR_MODULE_NOT_FOUND)\b/)?.[0]??'process_error';
    throw new Error(name+'_'+code);
  }
  return p.stdout;
};
function npmPath(){
  const candidates=[process.env.npm_execpath,join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js'),
    join(dirname(process.execPath),'../lib/node_modules/npm/bin/npm-cli.js')];
  const cli=candidates.find(p=>p?.endsWith('npm-cli.js')&&existsSync(p));
  if(!cli)throw new Error('npm_cli_missing');return cli;
}
function minimalEnv(){
  return Object.fromEntries(['PATH','Path','SystemRoot','WINDIR','ComSpec','PATHEXT','SystemDrive','TEMP','TMP',
    'HOME','USERPROFILE','APPDATA','LOCALAPPDATA','NUMBER_OF_PROCESSORS'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]));
}
async function events(data){
  try{return (await readFile(join(data,'events.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);}
  catch{return [];}
}
const temp=await mkdtemp(join(tmpdir(),'riva-signed-lifecycle-'));
const data=join(temp,'data'), state=join(temp,'profile','.rivastock-ai-bridge');
const root=join(temp,'RivaStock','AI-Bridge');
let installed=false,startupConfigured=false,supervisor=null, result, phase='prepare',windowsEnv;
try{
  const npm=npmPath(), clean=minimalEnv();windowsEnv={...clean};
  await mkdir(data,{recursive:true});await mkdir(join(temp,'profile'),{recursive:true});
  const npmrc=join(temp,'empty.npmrc');await writeFile(npmrc,'');
  const baseEnv={...clean,npm_execpath:npm,npm_config_userconfig:npmrc,
    npm_config_globalconfig:join(temp,'empty-global.npmrc'),npm_config_cache:join(temp,'npm-cache'),
    npm_config_registry:'https://registry.npmjs.org/',npm_config_audit:'false',npm_config_fund:'false',
    npm_config_fetch_retries:'0',npm_config_fetch_timeout:'30000',
    RIVASTOCK_BRIDGE_SIGNING_KEY_FILE:join(temp,'test-key.pem')};
  await writeFile(baseEnv.npm_config_globalconfig,'');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  await writeFile(baseEnv.RIVASTOCK_BRIDGE_SIGNING_KEY_FILE,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const previousRepo=join(temp,'previous-source');await mkdir(previousRepo);
  const tar=join(temp,'previous.tar');
  stage('archive','git',['-C',repo,'archive','--format=tar','-o',tar,baseline,
    'scripts/package-ai-bridge.mjs','tools/rivastock-ai-bridge']);
  stage('extract_archive','tar',['-xf',tar,'-C',previousRepo]);
  const previousOut=join(temp,'previous-package'),candidateOut=join(temp,'candidate-package');
  phase='pack';
  for(const [source,out] of [[previousRepo,previousOut],[repo,candidateOut]]) {
    stage('pack',process.execPath,[join(source,'scripts/package-ai-bridge.mjs')],
      {cwd:source,env:{...baseEnv,RIVASTOCK_BRIDGE_OUTPUT_DIR:out}});
  }
  const readRelease=async(dir,version)=>{
    const envelope=await json(join(dir,'rivastock-ai-bridge-manifest.json'));
    const payload=Buffer.from(envelope.payload,'base64');
    assert.ok(verify(null,payload,publicKey,Buffer.from(envelope.signature,'base64')));
    const release=JSON.parse(payload),bytes=await readFile(join(dir,'rivastock-ai-bridge-'+version+'.tgz'));
    assert.equal(release.version,version);verifyPackage(bytes,release);
    return {envelope,release,bytes};
  };
  const previous=await readRelease(previousOut,'2.4.2');
  const candidate=await readRelease(candidateOut,'2.4.31');
  const publicPem=publicKey.export({type:'spki',format:'pem'});
  assert.equal(verifyManifest(candidate.envelope,publicPem,
    'https://updates.invalid/downloads/rivastock-ai-bridge-manifest.json','2.4.2').version,'2.4.31');
  await writeFile(join(data,'candidate-manifest.json'),JSON.stringify(candidate.envelope));
  await writeFile(join(data,'candidate.tgz'),candidate.bytes);
  const source=join(temp,'previous-install');await extractPackage(previous.bytes,source);
  phase='install_dependencies';
  const installEnv={...baseEnv};delete installEnv.RIVASTOCK_BRIDGE_SIGNING_KEY_FILE;
  const config=join(temp,'bridge.env');
  await writeFile(config,[
    'AI_BRIDGE_ENDPOINT=https://bridge.invalid/endpoint',
    'AI_BRIDGE_TOKEN=fixture-token-00000000000000000000000000000000',
    'AI_BRIDGE_WORKER_ID=10000000-0000-4000-8000-000000000001',
    'AI_BRIDGE_UPDATE_MANIFEST_URL=https://updates.invalid/downloads/rivastock-ai-bridge-manifest.json',
  ].join('\n'));
  // The child processes inherit only test configuration and the explicit transport.
  for(const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env,baseEnv,{USERPROFILE:join(temp,'profile'),HOME:join(temp,'profile'),
    LOCALAPPDATA:temp,APPDATA:join(temp,'appdata'),RIVA_CERT_DATA:data,
    NODE_OPTIONS:'--import='+pathToFileURL(resolve(repo,'scripts/fixtures/ai-bridge-windows-transport.mjs')).href});
  delete process.env.RIVASTOCK_BRIDGE_SIGNING_KEY_FILE;
  await mkdir(join(temp,'localappdata'),{recursive:true});await mkdir(join(temp,'appdata'),{recursive:true});
  assert.equal(homedir(),join(temp,'profile'));
  // No network is reachable through the supervisor in the orchestrator either.
  await import('./fixtures/ai-bridge-windows-transport.mjs');
  const configureStartup=mode=>{
    const ps=join(windowsEnv.WINDIR,'System32','WindowsPowerShell','v1.0','powershell.exe');
    stage('windows_startup_'+mode,ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
      join(root,'launcher','configure-startup.ps1'),'-Mode',mode,'-LauncherRoot',root],{env:windowsEnv});
  };
  phase='install';
  // The Windows known folders belong to the real hosted user. Keep that
  // environment for shortcut setup; run the Bridge with the isolated profile.
  await installFromDirectory(source,config,root,state,false);installed=true;
  phase='install_dependencies';
  stage('npm_ci',process.execPath,[npm,'ci','--include=dev','--no-audit','--no-fund'],
    {cwd:join(root,'versions','2.4.2'),env:installEnv});
  if(hosted) {
    phase='windows_startup';
    startupConfigured=true;configureStartup('install');
    const wscript=join(windowsEnv.WINDIR,'System32','wscript.exe');
    const starter=spawn(wscript,['//B','//NoLogo',join(root,'launcher','start.vbs')],
      {env:process.env,stdio:'ignore',detached:true,windowsHide:true});
    await new Promise((resolve,reject)=>{starter.once('spawn',resolve);starter.once('error',reject);});
    starter.unref();
  }
  await writeFile(join(state,'session-sentinel'),'preserve');
  if(!hosted) {supervisor=runSupervisor(root,state);supervisor.catch(()=>{});}
  const status=()=>json(join(state,'status.json'));
  const pointer=()=>json(join(root,'active.json'));
  const history=()=>json(join(state,'update-history.json'));
  const connected=version=>wait(async()=>{const s=await status();return s?.state==='connected'&&s.version===version;},120000);
  phase='initial_connect';console.log('Windows startup configured; waiting for previous worker.');
  await connected('2.4.2');
  assert.ok((await events(data)).some(e=>e.version==='2.4.2'&&e.action==='worker_start'));
  phase='rollback';console.log('Previous worker connected; testing rollback.');
  await writeFile(join(data,'fail-candidate'),'test');
  await sendControl('update',undefined,state);
  await wait(async()=>{const h=await history(),p=await pointer(),s=await status();
    return h?.some(e=>e.version==='2.4.31'&&e.result==='rolled_back')&&p?.current==='2.4.2'
      &&p.pending===null&&s?.state==='connected'&&s.version==='2.4.2'
      && (await events(data)).some(e=>e.version==='2.4.31'&&e.action==='worker_start')
      &&(await events(data)).filter(e=>e.version==='2.4.2'&&e.action==='worker_start').length>=2;});
  await rm(join(data,'fail-candidate'));
  phase='update';console.log('Rollback confirmed; testing signed update.');
  await sendControl('update',undefined,state);
  await wait(async()=>{const h=await history(),p=await pointer();return h?.some(e=>e.version==='2.4.31'&&e.result==='installed')
    &&p?.current==='2.4.31'&&p.previous==='2.4.2'&&p.pending===null;});
  await sendControl('restart',undefined,state);
  await connected('2.4.31');
  assert.ok((await events(data)).some(e=>e.version==='2.4.31'&&e.action==='worker_heartbeat'));
  phase='cleanup';console.log('Update and restart confirmed; cleaning up.');
  if(startupConfigured) {configureStartup('remove');startupConfigured=false;}
  await uninstall('--confirm-uninstall',false,root,state,false);installed=false;
  if(supervisor){await supervisor;supervisor=null;}
  assert.equal(await readFile(join(state,'session-sentinel'),'utf8'),'preserve');
  assert.equal(existsSync(join(root,'active.json')),false);
  assert.equal(existsSync(join(state,'supervisor.lock')),false);
  result={status:'passed',platform:process.platform,windows_startup:hosted,baseline,
    previous:'2.4.2',candidate:'2.4.31',candidate_sha256:createHash('sha256').update(candidate.bytes).digest('hex'),
    signing:'ephemeral_test_ed25519',checks:['signed_packages','real_previous_worker','rollback_on_start_failure',
      'signed_update','restart','uninstall_preserves_state','cleanup'],production_access:false};
  console.log(JSON.stringify(result,null,2));
} catch(error) {
  console.error('Signed Bridge rehearsal failed at '+phase+' ('+(error.code??(/^[a-zA-Z0-9_]+$/.test(error.message)?error.message:error.name))+').');
  const status=await json(join(state,'status.json')),pointer=await json(join(root,'active.json'));
  const seen=await events(data);
  console.error(JSON.stringify({phase,status:status?.state??null,version:status?.version??null,
    active:pointer?.current??null,events:seen.reduce((a,e)=>{const k=e.version+':'+e.action;a[k]=(a[k]??0)+1;return a;},{})}));
  process.exitCode=1;
} finally {
  if(startupConfigured) {
    try {
      const ps=join(windowsEnv.WINDIR,'System32','WindowsPowerShell','v1.0','powershell.exe');
      stage('windows_startup_cleanup',ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
        join(root,'launcher','configure-startup.ps1'),'-Mode','remove','-LauncherRoot',root],{env:windowsEnv});
    } catch {console.error('Windows startup cleanup failed.');process.exitCode=1;}
  }
  if(installed) {
    if(existsSync(join(state,'supervisor.lock'))) {
      await sendControl('stop',undefined,state).catch(()=>{});
      const deadline=Date.now()+45000;
      while(existsSync(join(state,'supervisor.lock'))&&Date.now()<deadline) await delay(500);
    }
    if(!existsSync(join(state,'supervisor.lock'))) await uninstall('--confirm-uninstall',false,root,state,false).catch(()=>{});
    else {console.error('Supervisor did not stop within the cleanup deadline.');process.exitCode=1;}
  }
  if(supervisor) {await sendControl('stop',undefined,state).catch(()=>{});await Promise.race([supervisor.catch(()=>{}),delay(15000)]);}
  process.chdir(repo);
  if(hosted) {
    // The hosted VM is destroyed after the job. Avoid a second recursive walk
    // of the large dependency trees after uninstall or a failed rehearsal.
    await rm(join(temp,'test-key.pem'),{force:true}).catch(()=>{process.exitCode=1;});
  } else await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:500}).catch(()=>{
    console.error('Temporary rehearsal cleanup failed.');process.exitCode=1;
  });
}
