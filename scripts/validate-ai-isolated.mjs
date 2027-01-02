import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { constants, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { parseMatrix } from './collect-ai-acceptance-evidence.mjs';
import { runIsolatedScenarios } from './ai-isolated-scenarios.mjs';
import { auditIsolatedMigrations, copyIsolatedMigrations } from './ai-isolated-safety.mjs';
import { localDockerSocket, startDockerLoopbackProxy } from './ai-docker-loopback-proxy.mjs';
import { runBoundedProcess } from './ai-isolated-process.mjs';
import { versionMigrationPlan, versionProbeSql } from './ai-version-migration-plan.mjs';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const cliEntry=join(root,'node_modules','supabase','dist','supabase.js');
const cliVersion='2.114.0';
let diagnosticPhase='initialization';
const safeEnv=()=>Object.fromEntries(['PATH','Path','SystemRoot','ComSpec','PATHEXT','HOME','USERPROFILE','TEMP','TMP',
  'LOCALAPPDATA','APPDATA','SystemDrive','WINDIR','ProgramData','ALLUSERSPROFILE'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]));
export function localOrigin(value) {
  const url=new URL(value);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password
    ||url.pathname!=='/'||url.search||url.hash) throw new Error('invalid_local_origin');
  return url.origin;
}
export function guardedFetch(origin, fetcher=fetch) {
  const allowed=localOrigin(origin);
  return (input,init={})=>{
    const url=new URL(input instanceof Request ? input.url : String(input));
    if(url.origin!==allowed || url.username || url.password) throw new Error('external_request_blocked');
    return fetcher(input,{...init,redirect:'error'});
  };
}
export function parseStatus(text) {
  const values={};
  for(const line of text.split(/\r?\n/)) {
    const match=line.match(/^([A-Z_]+)=(?:"([^"]*)"|'([^']*)'|([^\s]+))$/);
    if(match) values[match[1]]=match[2]??match[3]??match[4];
  }
  return values;
}
export function supabaseDiagnostic(output,args,timedOut=false) {
  const migrations=[...output.matchAll(/\b\d{4,20}_[a-zA-Z0-9_]+\.sql\b/g)];
  const state=output.match(/SQLSTATE\s+([A-Z0-9]{5})\b/)?.[1];
  const syntaxToken=output.match(/syntax error at or near ["']([^"'\r\n]{1,80})["']/i)?.[1];
  const statement=output.match(/At statement:\s*(\d+)/i)?.[1];
  const category=[[/address already in use|port is already allocated/i,'port_conflict'],
    [/health.?check|unhealthy/i,'health_check'],[/failed to pull|pull access denied|manifest unknown/i,'image_pull'],
    [/migration|SQLSTATE/i,'migration'],[/invalid.*config|failed to parse/i,'configuration'],
    [/network/i,'network']].find(([pattern])=>pattern.test(output))?.[1];
  // Only fixed diagnostic vocabulary is allowed through. SQL, paths, tokens,
  // connection strings and arbitrary container output are never printed.
  const words=new Set(('error failed failure fatal panic cannot could not unable to the a an of for from in on at ' +
    'start starting started stop stopping create creating created connect connecting connection refused reset timeout timed out ' +
    'docker container containers image images pull pulling network endpoint daemon response status exit code exited unhealthy ' +
    'health check permission denied access forbidden no such file directory exists invalid argument configuration config ' +
    'database db postgres migration migrations apply applying execute executing statement syntax already in use allocated ' +
    'column expression type character varying uuid text jsonb integer boolean timestamp record return returns result query structure does match is not but function operator cast sql value ' +
    'server client socket port bind address resource exhausted memory killed signal process stopped terminated').split(' '));
  const hints=output.split(/\r?\n/).filter(line=>/error|failed|fatal|panic|cannot|unable/i.test(line)).slice(-4)
    .map(line=>(line.toLowerCase().match(/[a-z]+/g)??[]).slice(0,24).map(word=>words.has(word)?word:'?').join(' '));
  return {operation:args.includes('start')?'start':args.includes('stop')?'stop':args.includes('status')?'status':'version',
    ...(category?{category}:{}),...(migrations.length?{last_migration:migrations.at(-1)[0]}:{}),
    ...(syntaxToken?{syntax_token_sha256:createHash('sha256').update(syntaxToken).digest('hex').slice(0,16)}:{}),
    ...(statement?{statement:Number(statement)}:{}),
    ...(state?{sqlstate:state}:{}),...(hints.length?{hints}:{}),...(timedOut?{timeout:true}:{})};
}
function command(exe,args,{timeout=120000,env=safeEnv(),label=exe}={}) {
  const result=spawnSync(exe,args,{encoding:'utf8',env,windowsHide:true,timeout,maxBuffer:16*1024*1024});
  if(result.error||result.status!==0) {
    const error=new Error('command_failed:'+label);
    if(label==='supabase') {
      const output=(result.stdout??'')+'\n'+(result.stderr??'');
      error.diagnostic=supabaseDiagnostic(output,args,result.error?.code==='ETIMEDOUT');
      if(Number.isInteger(result.status)) error.diagnostic.exit_code=result.status;
      if(/^SIG[A-Z]+$/.test(result.signal??'')) error.diagnostic.signal=result.signal;
      if(['ENOBUFS','ENOENT','EACCES','ETIMEDOUT'].includes(result.error?.code)) error.diagnostic.spawn_error=result.error.code;
      error.diagnostic.output_bytes=Buffer.byteLength(output);
    }
    throw error;
  }
  return result.stdout??'';
}
function supabaseBinary() {
  // Use the platform binary from the pinned npm package directly. This avoids
  // leaving the wrapper's child running when a timed-out command is stopped.
  const platforms={win32:{x64:['windows-x64'],arm64:['windows-arm64']},
    linux:{x64:['linux-x64','linux-x64-musl'],arm64:['linux-arm64','linux-arm64-musl']},
    darwin:{x64:['darwin-x64'],arm64:['darwin-arm64']}};
  const require=createRequire(cliEntry);
  for(const platform of platforms[process.platform]?.[process.arch]??[]) {
    try {
      const path=join(dirname(require.resolve('@supabase/cli-'+platform+'/package.json')),'bin',
        process.platform==='win32'?'supabase.exe':'supabase');
      if(existsSync(path)) return path;
    } catch {}
  }
  throw new Error('npm_supabase_binary_missing');
}
function supabase(args,env,timeout=120000) {
  return command(supabaseBinary(),args,{env,timeout,label:'supabase'});
}
async function supabaseLifecycle(args,env,timeout) {
  const result=await runBoundedProcess(supabaseBinary(),args,{env,timeout});
  if(result.error||result.status!==0) {
    const error=new Error('command_failed:supabase');
    const output=result.stdout+'\n'+result.stderr;
    error.diagnostic=supabaseDiagnostic(output,args,result.error?.code==='ETIMEDOUT');
    if(Number.isInteger(result.status)) error.diagnostic.exit_code=result.status;
    if(/^SIG[A-Z]+$/.test(result.signal??'')) error.diagnostic.signal=result.signal;
    if(['ENOBUFS','ENOENT','EACCES','ETIMEDOUT'].includes(result.error?.code)) error.diagnostic.spawn_error=result.error.code;
    error.diagnostic.output_bytes=Buffer.byteLength(output);
    throw error;
  }
  return result.stdout;
}
async function freePort() {
  return new Promise((resolvePort,reject)=>{
    const server=createServer();
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolvePort(port));});
  });
}
async function ports(count) {
  const unique=new Set();
  while(unique.size<count) unique.add(await freePort());
  return [...unique];
}
function config(id,p) {
  return `project_id = "${id}"
[api]
enabled = true
port = ${p[0]}
schemas = ["public", "graphql_public"]
extra_search_path = ["public", "extensions"]
[db]
port = ${p[1]}
shadow_port = ${p[2]}
major_version = 17
[db.pooler]
enabled = false
port = ${p[3]}
[db.seed]
enabled = false
[studio]
enabled = false
port = ${p[4]}
[inbucket]
enabled = false
port = ${p[5]}
[auth]
enabled = true
site_url = "http://127.0.0.1:${p[0]}"
[auth.email]
enable_confirmations = false
[realtime]
enabled = false
[storage]
enabled = true
[analytics]
enabled = false
port = ${p[6]}
[edge_runtime]
enabled = false
`;
}
export function preflight(runCommand=command) {
  const missing=[];
  try{runCommand('docker',['--version'],{timeout:15000});}catch{missing.push('docker');}
  let cliHome;
  try {
    // The CLI initializes its local telemetry configuration even for --version.
    // Keep that write in a disposable directory instead of the user's home.
    cliHome=mkdtempSync(join(tmpdir(),'riva-supabase-preflight-'));
    const env={...safeEnv(),HOME:cliHome,USERPROFILE:cliHome,APPDATA:cliHome,LOCALAPPDATA:cliHome,
      SUPABASE_TELEMETRY_DISABLED:'1',DO_NOT_TRACK:'1'};
    if(!existsSync(cliEntry)||supabase(['--version'],env,15000).trim()!==cliVersion) missing.push('npm_supabase');
  } catch {missing.push('npm_supabase');}
  finally {if(cliHome) rmSync(cliHome,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
  if(missing.length) return {ready:false,reason:'missing_tools',missing};
  let endpoint;
  try {
    endpoint=runCommand('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}']).trim();
    try { localDockerSocket(endpoint); } catch { return {ready:false,reason:'nonlocal_docker'}; }
    runCommand('docker',['info','--format','{{.ServerVersion}}'],{timeout:30000});
  } catch {return {ready:false,reason:'docker_unavailable'};}
    return {ready:true,endpoint};
}
function sourceTree() {
  return command('git',['-C',root,'rev-parse','HEAD^{tree}']).trim();
}
function ownedNetwork(id,nonce) {
  if(!/^[a-f0-9]{64}$/.test(id)) throw new Error('invalid_network_id');
  const info=JSON.parse(command('docker',['network','inspect',id,'--format','{{json .}}']));
  if(info.Id!==id||info.Internal!==false||info.Labels?.['riva.ai.isolated']!==nonce
    ||info.Driver!=='bridge') {
    throw new Error('network_ownership_failed');
  }
  return info;
}
export function verifyLoopbackPortBindings(ports) {
  let bindingCount=0,nonlocalCount=0;
  for(const bindings of Object.values(ports??{})) {
    for(const binding of bindings??[]) {
      bindingCount++;
      if(!['127.0.0.1','::1'].includes(binding?.HostIp)) nonlocalCount++;
    }
  }
  if(nonlocalCount) {
    const error=new Error('nonlocal_port_binding');
    error.diagnostic={operation:'verify_port_bindings',binding_count:bindingCount,nonlocal_count:nonlocalCount};
    throw error;
  }
  return {binding_count:bindingCount,loopback_only:true};
}
// A disposable container with no listening service checks the daemon's actual
// publication behavior before Supabase receives any data or credentials.
function verifyPublicationCanary(network,nonce,image,env) {
  const name='riva-ai-port-check-'+nonce;
  let id=null;
  try {
    id=command('docker',['create','--name',name,'--network',network,'--label',
      'riva.ai.isolated='+nonce,'--publish','65534/tcp',image,'sleep','60'],{env}).trim();
    if(!/^[a-f0-9]{64}$/.test(id)) throw new Error('invalid_canary_id');
    const configured=JSON.parse(command('docker',['inspect',id,'--format','{{json .HostConfig.PortBindings}}']));
    if(verifyLoopbackPortBindings(configured).binding_count!==1) throw new Error('canary_binding_missing');
    command('docker',['start',id]);
    const actual=JSON.parse(command('docker',['inspect',id,'--format','{{json .NetworkSettings.Ports}}']));
    if(verifyLoopbackPortBindings(actual).binding_count!==1
      || actual['65534/tcp']?.[0]?.HostIp!=='127.0.0.1'
      || !/^\d+$/.test(actual['65534/tcp']?.[0]?.HostPort??'')) throw new Error('canary_binding_missing');
  } finally {
    // Only remove the named, labelled disposable canary, even after a partial create.
    let info;
    try { info=JSON.parse(command('docker',['inspect',name,'--format','{{json .}}'])); }
    catch { if(id) throw new Error('canary_cleanup_failed'); }
    if(info) {
      if(info.Name!=='/'+name||info.Config?.Labels?.['riva.ai.isolated']!==nonce
        ||(id&&info.Id!==id)) throw new Error('canary_ownership_failed');
      command('docker',['rm','--force',info.Id]);
    }
  }
}
// Emergency cleanup after a failed CLI stop. Only resources bearing the
// unguessable project label and attached to our verified network are eligible.
function cleanupOwnedProject(network,nonce,project) {
  const info=ownedNetwork(network,nonce);
  const label='com.supabase.cli.project='+project;
  const ids=command('docker',['ps','--all','--quiet','--no-trunc','--filter','label='+label]).trim().split(/\s+/).filter(Boolean);
  const verified=[];
  for(const id of ids) {
    if(!/^[a-f0-9]{64}$/.test(id)) throw new Error('cleanup_container_unverified');
    const item=JSON.parse(command('docker',['inspect',id,'--format','{{json .}}']));
    const networks=Object.entries(item.NetworkSettings?.Networks??{});
    if(item.Id!==id || item.Config?.Labels?.['com.supabase.cli.project']!==project
      || ![network,info.Name].includes(item.HostConfig?.NetworkMode)
      || networks.some(([name,value])=>name!==info.Name || (value.NetworkID && value.NetworkID!==network))) {
      throw new Error('cleanup_container_unverified');
    }
    verified.push(id);
  }
  const volumeNames=command('docker',['volume','ls','--quiet','--filter','label='+label]).trim().split(/\s+/).filter(Boolean);
  for(const name of volumeNames) {
    if(!/^[a-zA-Z0-9_.-]+$/.test(name) || !name.includes(project)) throw new Error('cleanup_volume_unverified');
    const volume=JSON.parse(command('docker',['volume','inspect',name,'--format','{{json .}}']));
    if(volume.Name!==name || volume.Labels?.['com.supabase.cli.project']!==project) throw new Error('cleanup_volume_unverified');
  }
  for(const id of verified) command('docker',['rm','--force',id]);
  for(const name of volumeNames) command('docker',['volume','rm',name]);
}
function verifyContainers(id,nonce) {
  const info=ownedNetwork(id,nonce);
  const containers=Object.keys(info.Containers??{});
  if(!containers.length) throw new Error('isolated_containers_missing');
  const addresses=[];
  for(const container of containers) {
    if(!/^[a-f0-9]{64}$/.test(container)) throw new Error('invalid_container_id');
    const settings=JSON.parse(command('docker',['inspect',container,'--format','{{json .NetworkSettings}}']));
    const networks=Object.values(settings.Networks??{});
    if(networks.length!==1||networks[0].NetworkID!==id) throw new Error('unexpected_container_network');
    const address=networks[0].IPAddress;
    if(!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address??'')) throw new Error('invalid_container_address');
    addresses.push(address);
    verifyLoopbackPortBindings(settings.Ports??{});
  }
  return {containers,addresses};
}
// Docker does not publish ports for an exclusively internal bridge. Apply an
// outbound deny policy inside each disposable container's own network namespace.
// The helper has NET_ADMIN only in that namespace and never mounts the Docker socket.
function restrictContainers(id,nonce,guardImage) {
  const {containers,addresses}=verifyContainers(id,nonce);
  const allow=addresses.map(address=>`iptables -w -A RIVA_AI_EGRESS -d ${address}/32 -j ACCEPT`).join('\n');
  const script=`set -eu
iptables -w -N RIVA_AI_EGRESS
iptables -w -A RIVA_AI_EGRESS -o lo -j ACCEPT
iptables -w -A RIVA_AI_EGRESS -m conntrack --ctstate ESTABLISHED --ctdir REPLY -j ACCEPT
${allow}
iptables -w -A RIVA_AI_EGRESS -j REJECT
iptables -w -I OUTPUT 1 -j RIVA_AI_EGRESS
iptables -w -C OUTPUT -j RIVA_AI_EGRESS
ip6tables -w -N RIVA_AI_EGRESS
ip6tables -w -A RIVA_AI_EGRESS -o lo -j ACCEPT
ip6tables -w -A RIVA_AI_EGRESS -m conntrack --ctstate ESTABLISHED --ctdir REPLY -j ACCEPT
ip6tables -w -A RIVA_AI_EGRESS -j REJECT
ip6tables -w -I OUTPUT 1 -j RIVA_AI_EGRESS
ip6tables -w -C OUTPUT -j RIVA_AI_EGRESS`;
  for(const container of containers) {
    command('docker',['run','--rm','--network','container:'+container,'--cap-drop','ALL','--cap-add','NET_ADMIN',
      guardImage,'sh','-ec',script],{timeout:60000});
  }
  const after=verifyContainers(id,nonce);
  if(after.containers.sort().join(',')!==containers.sort().join(',')) throw new Error('container_set_changed');
}
// psql preserves PostgreSQL's quoting rules for the full historical SQL.
// Run only inside the verified disposable database container, after egress is blocked.
function isolatedDatabase(network,nonce,project) {
  const {containers}=verifyContainers(network,nonce);
  const database=containers.filter(id=>command('docker',['inspect',id,'--format','{{.Name}}']).trim()===`/supabase_db_${project}`);
  if(database.length!==1) throw new Error('isolated_database_missing');
  return database[0];
}
function runIsolatedProbe(network,nonce,project,sql) {
  const database=isolatedDatabase(network,nonce,project);
  const result=spawnSync('docker',['exec','-i',database,'psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{
    input:sql,encoding:'utf8',env:safeEnv(),windowsHide:true,timeout:120000,maxBuffer:4*1024*1024});
  if(result.error||result.status!==0) throw new Error('isolated_version_probe_failed');
}
async function applyIsolatedMigrations(network,nonce,project,directory,selectedFiles=null) {
  const database=isolatedDatabase(network,nonce,project);
  const available=(await readdir(directory)).sort();
  const files=selectedFiles??available;
  if(files.some(file=>!available.includes(file))) throw new Error('migration_selection_missing');
  const chunks=['\\set ON_ERROR_STOP on\n\\set VERBOSITY verbose\n'];
  const positions=[];
  let line=3;
  for(const file of files) {
    if(!/^\d+_[a-zA-Z0-9_]+\.sql$/.test(file)) throw new Error('unexpected_migration');
    const sql=await readFile(join(directory,file),'utf8');
    positions.push({file,start:line+1});
    chunks.push(`\\echo RIVA_AI_MIGRATION_${file}\n`,sql,'\n;\n');
    line+=3+(sql.match(/\n/g)?.length??0);
  }
  const result=spawnSync('docker',['exec','-i',database,'psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-v','ECHO=errors','-f','-'],{
    input:chunks.join(''),encoding:'utf8',env:safeEnv(),windowsHide:true,timeout:600000,maxBuffer:32*1024*1024});
  if(result.error||result.status!==0) {
    const error=new Error('isolated_migration_failed');
    const markers=[...(result.stdout??'').matchAll(/RIVA_AI_MIGRATION_(\d+_[a-zA-Z0-9_]+\.sql)/g)];
    const state=(result.stderr??'').match(/ERROR:\s+([A-Z0-9]{5}):/)?.[1];
    const errorLine=(result.stderr??'').match(/(?:<stdin>|stdin|psql):?(\d+):\s*ERROR:\s+[A-Z0-9]{5}:([^\r\n]*)/);
    const localLine=errorLine?Number(errorLine[1]):null;
    const position=localLine?positions.findLast(p=>p.start<=localLine):null;
    const detail=errorLine?.[2]??(result.stderr??'').match(/ERROR:\s+[A-Z0-9]{5}:([^\r\n]*)/)?.[1]??'';
    const vocabulary=new Set('syntax error at near unterminated dollar quoted string end of input cannot insert multiple commands into a prepared statement column type expected does not match function aggregate relation argument missing invalid unexpected token or the to order by from language return for has is must'.split(' '));
    const words=(detail.toLowerCase().match(/[a-z]+/g)??[]).slice(0,22).map(w=>vocabulary.has(w)?w:'?').join(' ');
    const kind=[[/unterminated dollar.quoted/i,'unterminated_dollar'],[/unterminated quoted/i,'unterminated_quote'],
      [/syntax error at end of input/i,'unexpected_end'],[/syntax error at or near/i,'syntax_near'],
      [/cannot insert multiple commands/i,'multiple_commands'],[/syntax error/i,'syntax']].find(([re])=>re.test(detail))?.[1];
    const token=detail.match(/at or near ["']([^"'\r\n]{1,80})["']/i)?.[1];
    const guardHint=position?.file.endsWith('_riva_ai_isolated_guard.sql') && localLine
      ? (await readFile(join(directory,position.file),'utf8')).split('\n')
        .slice(Math.max(0,localLine-position.start-2),localLine-position.start+2)
        .map(line=>line.replace(/'(?:''|[^'])*'/g,"'?'").replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi,'?').slice(0,160)).join(' | ')
      : null;
    // Keep only SQL keywords and punctuation from PostgreSQL's error line.
    const sqlLine=(result.stderr??'').match(/^LINE \d+:([^\r\n]*)/m)?.[1]??'';
    const safeSqlWords=new Set('select insert into values on conflict do update set create function returns void language sql security definer search_path grant execute all revoke from public to table alter enable row level insert notify pgrst begin end if exists then return boolean declare exception when others null perform extension'.split(' '));
    const sqlShape=sqlLine.toLowerCase().replace(/'(?:''|[^'])*'/g,'?').replace(/[a-z_][a-z_0-9]*/g,w=>safeSqlWords.has(w)?w:'?').replace(/[^a-z_0-9?(),;.$= :*]/g,'?').slice(0,160);
    // Match echoed failing SQL against local files without printing SQL or values.
    const echoed=(result.stderr??'').split(/\r?\n/);
    const matches=[];
    for(const file of files) {
      const lines=(await readFile(join(directory,file),'utf8')).split('\n');
      for(let i=0;i<lines.length;i++) {
        const line=lines[i].trim();
        if(line.length>=24 && !line.startsWith('--') && echoed.some(e=>e.trim()===line))
          matches.push({file,line:i+1});
      }
    }
    error.diagnostic={operation:'psql_migrations',...(markers.length?{last_migration:markers.at(-1)[1]}:{}),
      ...(state?{sqlstate:state}:{}),...(position?{line:localLine-position.start+1}:{}),...(matches.length?{echo_matches:matches.slice(-20)}:{}),
      ...(kind?{kind}:{}),...(words?{words}:{}),...(token?{token_sha256:createHash('sha256').update(token).digest('hex').slice(0,16)}:{})};
    throw error;
  }
}
function isolatedCliEnv(dir,endpoint) {
  return {...safeEnv(),HOME:join(dir,'home'),USERPROFILE:join(dir,'home'),
    APPDATA:join(dir,'home'),LOCALAPPDATA:join(dir,'home'),DOCKER_CONFIG:join(dir,'home','docker'),
    DOCKER_HOST:endpoint,SUPABASE_TELEMETRY_DISABLED:'1',DO_NOT_TRACK:'1'};
}
async function prepareLunaHome(dir) {
  const source=join(process.env.AI_BRIDGE_CODEX_HOME?.trim()||join(process.env.USERPROFILE||homedir(),
    '.rivastock-ai-bridge','codex'),'auth.json');
  try {
    const stat=await lstat(source);
    if(!stat.isFile()||stat.isSymbolicLink()) return null;
    const home=join(dir,'luna-home');
    await mkdir(home,{mode:0o700});
    await copyFile(source,join(home,'auth.json'),constants.COPYFILE_EXCL);
    await chmod(join(home,'auth.json'),0o600);
    return home;
  } catch {return null;}
}
function runPrivateAttention(home,outputDirectory) {
  const privateDir=resolve(outputDirectory??join(homedir(),'.rivastock-ai-bridge','validation','integral'));
  if(!outsideRepo(privateDir)) throw new Error('output_must_be_outside_repository');
  const runner=join(root,'tools/rivastock-ai-bridge/test/semantic-eval/validate-real.mjs');
  return mkdir(privateDir,{recursive:true,mode:0o700}).then(()=>{
    const result=spawnSync(process.execPath,[runner,'--output-directory',privateDir],{
      cwd:join(root,'tools/rivastock-ai-bridge'),encoding:'utf8',windowsHide:true,timeout:75*60_000,
      maxBuffer:16*1024*1024,env:{...safeEnv(),AI_BRIDGE_CODEX_HOME:home,...Object.fromEntries(
        ['CODEX_CLI_PATH'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]))}});
    return {status:result.status===0?'attention_24_passed':result.status===2?'blocked':'failed',
      scope:'attention_only',private_directory:privateDir};
  });
}
function outsideRepo(path) {
  const rel=relative(root,path);
  return rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel);
}
function blockedReason(n) {
  if(n<=12)return 'teaching_generation_review_or_version_flow';
  if(n<=27)return 'real_worker_persistent_conversation';
  if(n<=42)return 'worker_catalog_media_or_dispatch';
  if(n<=52)return 'knowledge_retrieval_and_model';
  if(n<=64)return 'tenant_role_or_worker_flow';
  if(n<=76)return 'agent_action_execution_and_authorization';
  if(n<=86)return 'worker_queue_and_isolated_channel';
  if(n<=94)return 'browser_private_media_and_draft';
  return 'scheduler_execution_and_recovery';
}
async function runLocal(workdir,port,nonce,{luna,browser,closure,cliEnv,lunaHome}) {
  const status=parseStatus(supabase(['--workdir',workdir,'status','--output','env'],cliEnv));
  const origin=localOrigin(status.API_URL??status.SUPABASE_URL??'');
  if(origin!==`http://127.0.0.1:${port}`) throw new Error('unexpected_api_origin');
  const anon=status.ANON_KEY??status.PUBLISHABLE_KEY;
  const key=status.SERVICE_ROLE_KEY??status.SECRET_KEY;
  if(!anon||!key) throw new Error('local_keys_unavailable');
  const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{fetch:guardedFetch(origin)}};
  const service=createClient(origin,key,options);
  const guard=await service.from('riva_ai_isolated_guard').select('nonce').single();
  if(guard.error||guard.data?.nonce!==nonce) throw new Error('isolated_guard_failed');
  async function makeOwner(label) {
    const email=`riva-ai-${label}-${nonce}@example.invalid`;
    const password=randomBytes(32).toString('base64url')+'aA1!';
    const created=await service.auth.admin.createUser({email,password,email_confirm:true,
      user_metadata:{business_name:'Riva AI '+label+' '+nonce}});
    if(created.error||!created.data.user) throw new Error('local_user_creation_failed');
    const owner=created.data.user.id;
    // Platform tables intentionally have restricted grants. This helper exists
    // only in the disposable database and cannot be called by client roles.
    let plan;
    for(let i=0;i<20;i++) {
      plan=await service.rpc('riva_ai_isolated_set_plan',{p_owner:owner});
      if(plan.error?.code!=='PGRST202') break;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    if(plan.error) {
      const error=new Error('local_plan_setup_failed');
      if(/^[A-Z0-9]{5,8}$/.test(plan.error.code??'')) error.diagnostic={sqlstate:plan.error.code};
      throw error;
    }
    const client=createClient(origin,anon,options);
    const login=await client.auth.signInWithPassword({email,password});
    if(login.error||login.data.user?.id!==owner) throw new Error('local_login_failed');
    return {owner,client,email,password};
  }
  const first=await makeOwner('a'), second=await makeOwner('b');
  const device=await first.client.rpc('pair_ai_bridge_device',{p_name:'Riva AI isolated test'});
  if(device.error||!device.data?.device_id) {
    const error=new Error('local_worker_setup_failed');
    if(/^[A-Z0-9]{5,8}$/.test(device.error?.code??'')) error.diagnostic={sqlstate:device.error.code};
    throw error;
  }
  if(closure) {
    const {runDirectedClosure}=await import('./ai-isolated-closure.mjs');
    const directedClosure=await runDirectedClosure({service,first,second,worker:device.data.device_id,home:lunaHome});
    return {checks:[],workerLuna:directedClosure.worker_luna,directedClosure,
      browserFlow:{status:'reused_evidence'},scheduler:{status:'reused_evidence'}};
  }
  const checks=await runIsolatedScenarios({a:first.client,b:second.client,service,ownerA:first.owner,ownerB:second.owner,worker:device.data.device_id,origin});
  const {runIsolatedScheduler}=await import('./ai-isolated-scheduler.mjs');
  const scheduler=await runIsolatedScheduler({client:first.client,service,owner:first.owner});
  let workerLuna={status:'not_requested'};
  if(luna) {
    const {runIsolatedLuna}=await import('./ai-isolated-luna.mjs');
    workerLuna=lunaHome
      ? await runIsolatedLuna({service,client:first.client,owner:first.owner,worker:device.data.device_id,home:lunaHome})
      : {status:'blocked',reason:'local_auth_file_missing'};
  }
  let browserFlow={status:'not_requested'};
  if(browser) {
    const {runIsolatedBrowser}=await import('./ai-isolated-browser.mjs');
    browserFlow=await runIsolatedBrowser({root,origin,anon,email:first.email,password:first.password,
      client:first.client,second:{owner:second.owner,email:second.email,password:second.password},env:safeEnv()});
    if(browserFlow.status==='passed_isolated_flow') {
      for(const [number,scope] of [[47,'browser_pending_search_timeout_and_keyword_fallback'],[59,'browser_signout_signin_and_draft_isolation'],
        [87,'browser_microphone_denial_and_ui_error_with_stubbed_recognition'],
        [88,'browser_pdf_extraction'],[89,'browser_docx_extraction'],[90,'browser_local_ocr'],
        [93,'browser_invalid_attachment_rejected']]) checks.push({number,scope,status:'passed_isolated_flow'});
    }
  }
  return {checks,workerLuna,browserFlow,scheduler};
}
export async function validateIsolated({run=false,luna=false,browser=false,closure=false,versionClosure=false,outputDirectory}={}) {
  diagnosticPhase='matrix';
  const matrix=parseMatrix(await readFile(join(root,'docs/ai/MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md'),'utf8'));
  diagnosticPhase='migration_audit';
  const migrationCount=await auditIsolatedMigrations(join(root,'supabase/migrations'));
  const versionPlan=versionClosure?versionMigrationPlan(root):null;
  diagnosticPhase='preflight';
  const tree=sourceTree(), readiness=preflight();
  if(closure&&readiness.ready) {
    const auth=join(process.env.AI_BRIDGE_CODEX_HOME?.trim()||join(process.env.USERPROFILE||homedir(),
      '.rivastock-ai-bridge','codex'),'auth.json');
    try {
      const stat=await lstat(auth);
      if(!stat.isFile()||stat.isSymbolicLink()) throw new Error('invalid_auth_file');
    } catch {readiness.ready=false;readiness.reason='local_auth_file_missing';}
  }
  const results=new Map();
  let environment={status:readiness.ready?'not_started':'blocked',ready:readiness.ready,
    ...(readiness.reason?{reason:readiness.reason}:{}),...(readiness.missing?{missing:readiness.missing}:{})};
  let provider={status:'not_requested'};
  let workerLuna={status:'not_requested'};
  let browserFlow={status:'not_requested'};
  let scheduler={status:'not_requested'};
  let directedClosure={status:closure?'blocked':'not_requested',...(closure?{reason:readiness.reason??'isolated_environment_not_ready'}:{})};
  let versionResult={status:versionClosure?'blocked':'not_requested',...(versionClosure?{
    baseline:versionPlan.baseline,unchanged:versionPlan.baseline_files.length,
    added:versionPlan.added_files.length,manifest_sha256:versionPlan.sha256}:{} )};
  if(run&&readiness.ready) {
    diagnosticPhase='workspace';
    if(command('git',['-C',root,'status','--porcelain']).trim()) throw new Error('working_tree_not_clean');
    const dir=await mkdtemp(join(tmpdir(),'riva-ai-isolated-'));
    const id='riva-ai-'+randomUUID().replace(/-/g,'').slice(0,16), nonce=randomUUID();
    let attempted=false, stopped=false, network=null,guardImage=null,proxy=null;
    const cliEnv=isolatedCliEnv(dir,readiness.endpoint);
    try {
      diagnosticPhase='ports';
      const p=await ports(7);
      diagnosticPhase='migration_copy';
      await mkdir(join(dir,'supabase'),{recursive:true});
      await mkdir(join(dir,'home'),{recursive:true});
      await mkdir(join(dir,'supabase/migrations'),{recursive:true});
      await copyIsolatedMigrations(join(root,'supabase/migrations'),join(dir,'isolated-migrations'));
      await writeFile(join(dir,'supabase/config.toml'),config(id,p),{mode:0o600});
      await writeFile(join(dir,'isolated-migrations/20990101000000_riva_ai_isolated_guard.sql'),
        `CREATE TABLE public.riva_ai_isolated_guard(nonce text PRIMARY KEY);
ALTER TABLE public.riva_ai_isolated_guard ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.riva_ai_isolated_guard FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.riva_ai_isolated_guard TO service_role;
INSERT INTO public.riva_ai_isolated_guard VALUES ('${nonce}');
CREATE FUNCTION public.riva_ai_isolated_set_plan(p_owner uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.business_subscriptions(owner_uid,plan_code,status) VALUES(p_owner,'pro','active')
  ON CONFLICT(owner_uid) DO UPDATE SET plan_code='pro',status='active';
$$;
REVOKE ALL ON FUNCTION public.riva_ai_isolated_set_plan(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.riva_ai_isolated_set_plan(uuid) TO service_role;
-- Enable the actual scheduler in the disposable database when supported.
-- No external command is scheduled. The job invokes the existing local tick.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='pg_cron') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname='ai-internal-automations') THEN
      PERFORM cron.schedule('ai-internal-automations','* * * * *','SELECT public.ai_internal_automation_tick()');
    END IF;
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;
CREATE FUNCTION public.riva_ai_isolated_cron_ready() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ready boolean:=false;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM cron.job WHERE jobname=''ai-internal-automations'' AND active)' INTO ready;
  END IF;
  RETURN ready;
END $$;
REVOKE ALL ON FUNCTION public.riva_ai_isolated_cron_ready() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.riva_ai_isolated_cron_ready() TO service_role;
-- Fixture access only. Client roles and the production migrations are unchanged.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.products, public.customers,
  public.knowledge_documents, public.knowledge_document_versions, public.ai_skill_bindings,
  public.knowledge_index_jobs, public.knowledge_chunks,
  public.omni_profiles, public.omni_connections, public.omni_conversations, public.omni_settings,
  public.omni_messages, public.omni_suggestions, public.ai_internal_automations,
  public.ai_internal_automation_runs, public.omni_outbox, public.collaborators TO service_role;
GRANT SELECT ON public.quotes, public.orders TO service_role;
GRANT SELECT, UPDATE (expires_at) ON public.ai_action_requests, public.ai_teaching_expirations TO service_role;
NOTIFY pgrst, 'reload schema';\n`,{mode:0o600});
      const buildDir=join(dir,'firewall');
      await mkdir(buildDir);
      await writeFile(join(buildDir,'Dockerfile'),'FROM alpine:3.21\nRUN apk add --no-cache iptables\n');
      const imageTag='riva-ai-firewall:'+nonce;
      command('docker',['build','--tag',imageTag,buildDir],{timeout:600000});
      guardImage=imageTag;
      network=command('docker',['network','create','--driver','bridge','--label',
        'riva.ai.isolated='+nonce,
        'riva-ai-'+nonce]).trim();
      ownedNetwork(network,nonce);
      diagnosticPhase='docker_local_publication';
      proxy=await startDockerLoopbackProxy(readiness.endpoint,dir,safeEnv(),{id:network,name:'riva-ai-'+nonce,project:id});
      cliEnv.DOCKER_HOST=proxy.endpoint;
      verifyPublicationCanary(network,nonce,guardImage,cliEnv);
      attempted=true;
      diagnosticPhase='supabase_start';
      await supabaseLifecycle(['--workdir',dir,'start','--network-id',network,'--yes'],cliEnv,
        process.env.GITHUB_ACTIONS==='true'?8*60_000:20*60_000);
      diagnosticPhase='container_bindings';
      restrictContainers(network,nonce,guardImage);
      diagnosticPhase='migration_apply';
      const migrationsDir=join(dir,'isolated-migrations');
      let lunaHome=null;
      if(versionClosure) {
        await applyIsolatedMigrations(network,nonce,id,migrationsDir,versionPlan.baseline_files);
        diagnosticPhase='version_fixture';
        const ids=Array.from({length:4},()=>randomUUID());
        runIsolatedProbe(network,nonce,id,versionProbeSql(...ids,'seed'));
        diagnosticPhase='version_upgrade';
        await applyIsolatedMigrations(network,nonce,id,migrationsDir,
          [...versionPlan.added_files,'20990101000000_riva_ai_isolated_guard.sql']);
        diagnosticPhase='version_compatibility';
        runIsolatedProbe(network,nonce,id,versionProbeSql(...ids,'check'));
        versionResult={...versionResult,status:'passed_isolated_flow',scope:'baseline_upgrade_with_tenant_data_and_legacy_reads',
          release_rollback:'schema_retained_forward_compatible_reads_only'};
        browserFlow={status:'reused_evidence'};scheduler={status:'reused_evidence'};
      } else {
        await applyIsolatedMigrations(network,nonce,id,migrationsDir);
        diagnosticPhase='local_scenarios';
        lunaHome=(luna||closure)?await prepareLunaHome(dir):null;
        const local=await runLocal(dir,p[0],nonce,{luna,browser,closure,cliEnv,lunaHome});
        const checks=local.checks;
        workerLuna=local.workerLuna;
        browserFlow=local.browserFlow;
        scheduler=local.scheduler;
        if(closure) directedClosure=local.directedClosure;
        for(const check of checks) results.set(check.number,check);
      }
      environment={status:'completed',ready:true};
      if(luna&&lunaHome) provider=await runPrivateAttention(lunaHome,outputDirectory);
      else if(luna) provider={status:'blocked',reason:'local_auth_file_missing'};
    } catch(error) {
      environment={status:'blocked',reason:/^[a-z_]+(?::[a-z]+)?$/.test(error.message)?error.message:'isolated_setup_failed'};
      if(versionClosure) versionResult={...versionResult,status:'failed',stage:diagnosticPhase};
      if(error.diagnostic) environment.diagnostic=error.diagnostic;
      try {
        const trace=JSON.parse(await readFile(join(dir,'docker-proxy-trace.json'),'utf8'));
        if(Array.isArray(trace)) environment.diagnostic={...environment.diagnostic,docker_proxy:trace};
      } catch {}
    } finally {
      try {await rm(join(dir,'luna-home'),{recursive:true,force:true});}
      catch {environment.cleanup='auth_cleanup_failed';environment.local_directory=dir;}
      if(attempted) {
        try{await supabaseLifecycle(['--workdir',dir,'stop','--project-id',id,'--no-backup','--yes'],cliEnv,180000);stopped=true;}catch(error){
          const cleanupDiagnostic=error.diagnostic??{};
          try {
            const trace=JSON.parse(await readFile(join(dir,'docker-proxy-trace.json'),'utf8'));
            if(Array.isArray(trace)) cleanupDiagnostic.docker_proxy=trace;
          } catch {}
          environment.diagnostic={...environment.diagnostic,cleanup:cleanupDiagnostic};
          try {
            cleanupOwnedProject(network,nonce,id);
            stopped=true;
            environment.cleanup='recovered_after_stop_failure';
          } catch {
            environment.cleanup='stop_failed'; environment.local_directory=dir;
          }
        }
      } else stopped=true;
      if(network&&stopped) {
        try {ownedNetwork(network,nonce);command('docker',['network','rm',network]);}
        catch {environment.cleanup='network_cleanup_failed';environment.network_id=network;stopped=false;}
      }
      if(guardImage&&stopped) {
        try {command('docker',['image','rm',guardImage]);}
        catch {environment.cleanup='firewall_image_cleanup_failed';}
      }
      if(proxy) await proxy.close();
      if(stopped) await rm(dir,{recursive:true,force:true});
    }
  }
  if(luna&&provider.status==='not_requested') provider={status:'blocked',reason:'isolated_environment_not_ready'};
  const scenarios=(closure||versionClosure?[]:matrix.scenarios).map(({number,name})=>({
    number,name,isolated:results.get(number)??{number,status:'blocked',reason:blockedReason(number)},
    integral_status:'pending'
  }));
  return {schema:1,source_tree:tree,isolated_migrations_checked:migrationCount,environment,provider,
    worker_luna:workerLuna,browser:browserFlow,scheduler,directed_closure:directedClosure,version_closure:versionResult,
    integral_acceptance:false,scenarios};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if(args.some(a=>!['--run','--luna','--browser','--check','--closure','--version-closure'].includes(a)) || (args.includes('--check')&&args.includes('--run'))
    || ((args.includes('--luna')||args.includes('--browser')||args.includes('--closure')||args.includes('--version-closure'))&&!args.includes('--run'))
    || (args.includes('--closure')&&(args.includes('--luna')||args.includes('--browser')))
    || (args.includes('--version-closure')&&(args.includes('--closure')||args.includes('--luna')||args.includes('--browser')))) {
    process.stderr.write('Uso: node --import tsx scripts/validate-ai-isolated.mjs [--check | --run [--luna] [--browser] | --run --closure | --run --version-closure]\n');process.exit(2);
  }
  try {
    const out=await validateIsolated({run:args.includes('--run'),luna:args.includes('--luna'),browser:args.includes('--browser'),
      closure:args.includes('--closure'),versionClosure:args.includes('--version-closure')});
    // A preflight is read-only and must also work when the user's home is protected.
    if(args.includes('--check')) {
      process.stdout.write(JSON.stringify({environment:out.environment,migrations:out.isolated_migrations_checked,
        source_tree:out.source_tree,working_tree_clean:!command('git',['-C',root,'status','--porcelain']).trim(),
        integral_acceptance:false},null,2)+'\n');
      if(!out.environment.ready) process.exitCode=1;
    } else {
      diagnosticPhase='report';
      const dir=join(homedir(),'.rivastock-ai-bridge','validation','integral');
      if(!outsideRepo(dir)) throw new Error('output_must_be_outside_repository');
      await mkdir(dir,{recursive:true,mode:0o700});
      const file=join(dir,randomUUID()+'.json');
      await writeFile(file,JSON.stringify(out,null,2)+'\n',{mode:0o600,flag:'wx'});
      const counts={}; for(const s of out.scenarios) counts[s.isolated.status]=(counts[s.isolated.status]??0)+1;
      process.stdout.write(JSON.stringify({report:file,environment:out.environment.status,
        reason:out.environment.reason??null,missing:out.environment.missing??[],migrations:out.isolated_migrations_checked,provider:out.provider.status,
        worker_luna:out.worker_luna.status,browser:out.browser.status,scheduler:out.scheduler.status,scenarios:out.scenarios.length,isolated:counts,
        directed_closure:out.directed_closure.status,version_closure:out.version_closure,integral_acceptance:false},null,2)+'\n');
      if(args.includes('--run') && (out.environment.status!=='completed'||out.environment.cleanup||out.scenarios.some(s=>s.isolated.status==='failed')
        || (args.includes('--luna')&&out.worker_luna.status!=='passed_isolated_flow')
        || out.scheduler.status==='failed'
        || (args.includes('--browser')&&out.browser.status!=='passed_isolated_flow'))) process.exitCode=1;
      if(args.includes('--closure')&&out.directed_closure.status!=='passed_directed_checks')
        process.exitCode=out.directed_closure.status==='blocked'?2:1;
      if(args.includes('--run') && !args.includes('--closure') && !args.includes('--version-closure') && !process.exitCode && out.scenarios.some(s=>s.integral_status==='pending')) process.exitCode=2;
      if(args.includes('--version-closure') && (out.version_closure.status!=='passed_isolated_flow'||out.environment.cleanup))
        process.exitCode=out.version_closure.status==='blocked'?2:1;
      if(args.includes('--luna')&&out.provider.status!=='attention_24_passed') process.exitCode=1;
    }
  } catch(error) {
    process.stderr.write('Validación bloqueada: '+(/^[a-z_]+(?::[a-z]+)?$/.test(error.message)?error.message:'validation_failed')+'\n');
    const code=['ENOENT','EACCES','EPERM','ENOSPC','EINVAL'].includes(error.code)?error.code:'other';
    const type=['TypeError','RangeError','Error','SyntaxError'].includes(error.name)?error.name:'other';
    const frames=[...(error.stack??'').matchAll(/(?:validate-ai-isolated|ai-isolated-safety|collect-ai-acceptance-evidence)\.mjs:\d+:\d+/g)]
      .slice(0,3).map(m=>m[0]);
    process.stderr.write('Diagnostic: '+diagnosticPhase+':'+code+'\n');
    process.stderr.write('Location: '+type+' '+frames.join(' ')+'\n');
    process.exitCode=2;
  }
}
