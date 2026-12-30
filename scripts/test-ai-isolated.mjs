import './test-ai-isolated-process.mjs';
import './test-ai-docker-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardedFetch, localOrigin, parseStatus, preflight, supabaseDiagnostic, verifyLoopbackPortBindings } from './validate-ai-isolated.mjs';
import { runIsolatedScenarios } from './ai-isolated-scenarios.mjs';
import { copyIsolatedMigrations, isolatedMigration } from './ai-isolated-safety.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const lifecycle='20261104002800_platform_account_lifecycle.sql';

test('Supabase diagnostics retain only safe migration and error identifiers',()=>{
  const output='Applying migration 20261104002800_platform_account_lifecycle.sql...\nERROR secret=private (SQLSTATE 42P01)';
  const result=supabaseDiagnostic(output,['start']);
  assert.equal(result.operation,'start');
  assert.equal(result.category,'migration');
  assert.equal(result.last_migration,lifecycle);
  assert.equal(result.sqlstate,'42P01');
  assert.doesNotMatch(JSON.stringify(result.hints),/secret|private/);
});

test('preflight accepts only a local Docker endpoint and returns it',()=>{
  const docker=endpoint=>(_exe,args)=>args[0]==='context'?endpoint:'ok';
  if(process.platform!=='win32') assert.deepEqual(preflight(docker('unix:///var/run/docker.sock')),
    {ready:true,endpoint:'unix:///var/run/docker.sock'});
  assert.deepEqual(preflight(docker('npipe:////./pipe/dockerDesktopLinuxEngine')),
    {ready:true,endpoint:'npipe:////./pipe/dockerDesktopLinuxEngine'});
  for(const endpoint of ['tcp://remote.example:2375','npipe:////remote/pipe/docker','npipe://remote/pipe/docker'])
    assert.deepEqual(preflight(docker(endpoint)),{ready:false,reason:'nonlocal_docker'});
});

test('published container ports must be explicitly bound to IPv4 or IPv6 loopback',()=>{
  assert.deepEqual(verifyLoopbackPortBindings({
    '54321/tcp':[{HostIp:'127.0.0.1',HostPort:'54321'}],
    '54322/tcp':[{HostIp:'::1',HostPort:'54322'}],
    '54323/tcp':null
  }),{binding_count:2,loopback_only:true});
  for(const HostIp of ['0.0.0.0','::','192.168.1.8','',null,undefined]) {
    assert.throws(()=>verifyLoopbackPortBindings({'54321/tcp':[{HostIp,HostPort:'54321'}]}),error=>{
      assert.equal(error.message,'nonlocal_port_binding');
      assert.deepEqual(error.diagnostic,{operation:'verify_port_bindings',binding_count:1,nonlocal_count:1});
      assert.doesNotMatch(JSON.stringify(error.diagnostic),/192\.168|0\.0\.0\.0|\[::\]/);
      return true;
    });
  }
});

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

test('npm Supabase entry point runs through Node without a shell or global shim',()=>{
  const cli=join(root,'node_modules','supabase','dist','supabase.js');
  assert.equal(execFileSync(process.execPath,[cli,'--version'],{encoding:'utf8',windowsHide:true}).trim(),'2.114.0');
});

test('isolated migrations remove the external lifecycle job without changing the source',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'riva-ai-safety-test-'));
  const source=join(root,'supabase','migrations');
  try {
    const original=await readFile(join(source,lifecycle),'utf8');
    assert.match(original,/net\.http_post\(/i);
    const count=await copyIsolatedMigrations(source,join(dir,'migrations'));
    assert.ok(count>100);
    const isolated=await readFile(join(dir,'migrations',lifecycle),'utf8');
    assert.doesNotMatch(isolated,/net\.http_post\(|riva_project_url|cron\.schedule\(/i);
    assert.match(isolated,/COMMIT;\s*$/);
    assert.equal(await readFile(join(source,lifecycle),'utf8'),original);
    const ai=await readFile(join(dir,'migrations','20261228215000_ai_internal_automations.sql'),'utf8');
    assert.match(ai,/cron\.schedule\('ai-internal-automations'/);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('unknown external calls, cron jobs and lifecycle changes fail closed',()=>{
  for(const sql of ["SELECT net.http_post('https://example.com');","SELECT http_get('https://example.com');",
    "SELECT cron.schedule('unknown','* * * * *','SELECT public.other()');",
    "CREATE SERVER remote FOREIGN DATA WRAPPER postgres_fdw;","COPY x TO PROGRAM 'curl example.com';"]){
    assert.throws(()=>isolatedMigration('future.sql',sql));
  }
  assert.throws(()=>isolatedMigration(lifecycle,'BEGIN; COMMIT;'),/lifecycle_block_changed/);
});

test('fresh isolated quote migration drops the incompatible text default before casting',async()=>{
  const name='0006_fk_quote_client.sql';
  const source=await readFile(join(root,'supabase','migrations',name),'utf8');
  const isolated=isolatedMigration(name,source);
  assert.ok(isolated.indexOf('ALTER COLUMN client_id DROP DEFAULT')<isolated.indexOf('ALTER COLUMN client_id TYPE uuid'));
  assert.doesNotMatch(source,/ALTER COLUMN client_id DROP DEFAULT/);
});

test('product Data API grants retain row-level security and exclude anonymous access',async()=>{
  const sql=await readFile(join(root,'supabase','migrations','20261229000200_products_authenticated_access.sql'),'utf8');
  assert.match(sql,/ALTER TABLE public\.products ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql,/GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.products TO authenticated/i);
  assert.doesNotMatch(sql,/TO\s+(?:anon|PUBLIC)/i);
});

test('product policy grants only the collaborator columns it reads', async () => {
  const sql=await readFile(new URL('../supabase/migrations/20261229000300_product_policy_collaborator_columns.sql',import.meta.url),'utf8');
  assert.match(sql,/GRANT SELECT \(user_uid, owner_uid, revoked_at\) ON public\.collaborators TO authenticated/);
  assert.doesNotMatch(sql,/\bTO\s+(?:anon|PUBLIC)\s*;/i);
  assert.doesNotMatch(sql,/DISABLE ROW LEVEL SECURITY/i);
});

test('catalog search retains two-character model IDs without adding ordinary short words', async () => {
  const {PGlite}=await import('@electric-sql/pglite');
  const db=new PGlite();
  try {
    // The normalization fixture only covers the ASCII input in this regression.
    await db.exec("CREATE FUNCTION omni_agent_normalize(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower($1) $$");
    const sql=await readFile(new URL('../supabase/migrations/20261229000400_catalog_short_model_terms.sql',import.meta.url),'utf8');
    await db.exec(sql);
    const {rows}=await db.query('SELECT omni_agent_terms($1) terms',['cuanto sale el P9 9P S20 de 9']);
    assert.deepEqual(rows[0].terms,['9p','p9','s20']);
  } finally {await db.close();}
});
