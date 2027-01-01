import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Uses the locally authenticated Codex provider. No customer data or sends.
export async function createLunaRunner() {
  const { Codex }=await import(process.env.CODEX_SDK_MODULE || '@openai/codex-sdk');
  const directory=await mkdtemp(join(tmpdir(),'riva-omni-eval-'));
  const codex=new Codex({env:process.env});
  async function generate({prompt,model='gpt-6-luna',effort='low',signal,onUsage}) {
    const thread=codex.startThread({model,modelReasoningEffort:effort,sandboxMode:'read-only',
      approvalPolicy:'never',networkAccessEnabled:false,workingDirectory:directory,skipGitRepoCheck:true});
    const result=await thread.run(prompt,{signal,outputSchema:{type:'object',properties:{text:{type:'string'}},
      required:['text'],additionalProperties:false}});
    onUsage?.(result.usage);
    const parsed=JSON.parse(result.finalResponse);
    if(typeof parsed.text!=='string'||!parsed.text.trim())throw new Error('empty_provider_output');
    return parsed.text;
  }
  return {generate,close:()=>rm(directory,{recursive:true,force:true})};
}

export function failureCategory(error) {
  const s=String(error instanceof Error?error.message:error).toLowerCase();
  if(/json|unexpected token|unexpected end/.test(s))return 'invalid_provider_output';
  if(/refresh.{0,30}token|access token|credentials|authenticate|expired/.test(s))return 'authentication';
  if(/enoent|not found|cannot find|no such file/.test(s))return 'binary_or_model_missing';
  if(/spawn|failed to initialize|failed to start|failed to execute/.test(s))return 'process_start';
  if(/exited with code|exit code|process exited/.test(s))return 'provider_process_exit';
  if(/access denied|acceso denegado|permission denied|eperm/.test(s))return 'access_denied';
  if(/unauthorized|not logged|authentication|401|login/.test(s))return 'authentication';
  if(/connect|network|dns|resolve|timed out|timeout|enotfound/.test(s))return 'network_or_timeout';
  if(/model.*(unsupported|not found|not supported|invalid)/.test(s))return 'model_unavailable';
  return 'provider_error';
}

if(process.argv.includes('--preflight')) {
  let runner;
  const start=performance.now();
  try {
    runner=await createLunaRunner();
    const response=await runner.generate({prompt:'Respondé con la palabra OK.',signal:AbortSignal.timeout(30_000)});
    console.log(JSON.stringify({status:response.trim().toUpperCase()==='OK'?'passed':'unexpected_output',ms:Math.round(performance.now()-start)}));
  } catch(error) {
    const message=String(error instanceof Error?error.message:error).toLowerCase();
    const terms=['access denied','acceso denegado','connection','network','sandbox','schema','environment',
      'argument','executable','binary','failed','error','invalid','unauthorized','timeout','socket','stream',
      'permission','not found','model','unexpected','closed','windows','spawn','process','code','config',
      'refresh token','access token','credentials','authenticate','expired','rate limit','quota','forbidden',
      'failed to parse','failed to load','failed to read','failed to write','failed to create','failed to connect',
      'failed to send','failed to resolve','failed to open','failed to generate','failed to refresh','failed to fetch'];
    console.log(JSON.stringify({status:'blocked',category:failureCategory(error),
      errorType:error instanceof Error?error.name:'unknown',signals:terms.filter(t=>message.includes(t)),
      ms:Math.round(performance.now()-start)}));
    process.exitCode=1;
  } finally {await runner?.close();}
}
