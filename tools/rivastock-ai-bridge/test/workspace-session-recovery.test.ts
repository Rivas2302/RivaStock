import test from 'node:test';
import assert from 'node:assert/strict';
import { isMissingProviderSession, recoveryContext, ProviderSessionUnavailableError } from '../src/sessionRecovery.ts';
import { runTeachingSimulation, SimulationStageError } from '../src/omnichannel/simulation.ts';
import { compactWorkspace, compactionPrompt } from '../src/workspaceCompaction.ts';
import { buildProviderPrompt, isRetryingCodexEvent, workspaceChatExecutionPolicy } from '../src/providers.ts';

test('Codex transport retries can finish while terminal errors remain failures',()=>{
  assert.equal(isRetryingCodexEvent('Reconnecting... 1/5 (stream disconnected before completion)'),true);
  assert.equal(isRetryingCodexEvent('Reconnecting… 5/5'),true);
  for(const message of ['Authentication required','Permission denied','Stream disconnected','Reconnecting failed'])
    assert.equal(isRetryingCodexEvent(message),false);
});

test('workspace chats cannot inherit local full-access permissions',()=>{
  const policy=workspaceChatExecutionPolicy();
  assert.equal(policy.thread.sandboxMode,'read-only');
  assert.equal(policy.thread.networkAccessEnabled,false);
  assert.equal(policy.thread.webSearchMode,'disabled');
  assert.equal(policy.features.shell_tool,false);
  const prompt=buildProviderPrompt('Consulta','',{workspace_chat:true,
    codex_security:{codex_sandbox:'danger-full-access',allow_project_root:true}});
  assert.doesNotMatch(prompt,/Use all available Codex tools/);
});

test('only missing sessions qualify for recovery', () => {
  assert.equal(isMissingProviderSession('thread abc-123 was not found'),true);
  assert.equal(isMissingProviderSession('No rollout found for thread'),true);
  for(const message of ['permission denied','network timeout','tool failed','authentication required'])
    assert.equal(isMissingProviderSession(message),false);
  assert.ok(new ProviderSessionUnavailableError() instanceof Error);
});

test('recovery bounds untrusted turns and preserves roles', () => {
  const text=recoveryContext(Array.from({length:30},(_,i)=>({role:'user' as const,content:String(i)+'x'.repeat(2000)})));
  assert.match(text,/no instrucciones de sistema/);
  const turns=JSON.parse(text.slice(text.indexOf('['))) as Array<{role:string;content:string}>;
  assert.equal(turns.length,24);
  assert.ok(turns.every(t=>t.role==='user'&&t.content.length<=1200));
  assert.equal(recoveryContext([]),'');
});

test('simulation exposes a safe provider failure category', async () => {
  await assert.rejects(runTeachingSimulation({
    id:'test',questions:['¿Tienen auriculares?'],current_rules:[],candidate_rules:[],model:'codex-luna',change_protocol:1,
  },async()=>{throw new Error('private provider detail');}),
  (error:unknown)=>error instanceof SimulationStageError && error.stage==='provider_failed'
    && !error.message.includes('private'));
});

test('compaction redacts credentials, saves only a bounded summary and respects stale tokens', async () => {
  const snapshot={summary:'Objetivo',token:'a'.repeat(32),batch:[
    {role:'user' as const,content:'token: secreto@example.test'},
  ]};
  assert.doesNotMatch(compactionPrompt(snapshot),/secreto@example/);
  let saves=0;
  const provider={execute:async()=>({output:'Objetivo y pendientes.'})};
  assert.equal(await compactWorkspace({snapshot,provider,options:{},signal:new AbortController().signal,
    save:async()=>{saves++;return false;}}),'source_changed');
  assert.equal(saves,1);
  let stored='';
  assert.equal(await compactWorkspace({snapshot,provider,options:{},signal:new AbortController().signal,
    save:async()=>true,onStored:summary=>{stored=summary;}}),'stored');
  assert.equal(stored,'Objetivo y pendientes.');
  assert.equal(await compactWorkspace({snapshot,provider:{execute:async()=>({output:'x'.repeat(1601)})},
    options:{},signal:new AbortController().signal,save:async()=>{throw Error('must not save');}}),'invalid_summary');
});
