import { semanticDatasetHash } from './datasetHash.ts';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerTurn } from '../../src/omnichannel/answerTurn.ts';
import { contextualQuestion } from '../../src/omnichannel/context.ts';
import { CodexLocalProvider } from '../../src/providers.ts';
import { DEFAULT_CODEX_SECURITY } from '../../src/types.ts';
import type { ProviderUsage } from '../../src/omnichannel/providerUsage.ts';
import { semanticCases } from './cases.ts';
import { isCriticalCase, scoreAnswer, summarizeSemanticPaths } from './rubric.ts';

const args=process.argv.slice(2);
const value=(name:string)=>{const index=args.indexOf(name);return index<0?undefined:args[index+1];};
const integer=(name:string,fallback:number,min:number,max:number)=>{
  const raw=value(name);if(raw===undefined)return fallback;
  const n=Number(raw);if(!Number.isInteger(n)||n<min||n>max)throw new Error(name+' fuera de rango.');
  return n;
};
const limit=integer('--limit',3,1,semanticCases.length);
const repeat=integer('--repeat',1,1,3);
const id=value('--case');
const cases=id?semanticCases.filter(c=>c.id===id):semanticCases.slice(0,limit);
if(!cases.length||new Set(semanticCases.map(c=>c.id)).size!==semanticCases.length)throw new Error('Casos inválidos.');
if(!args.includes('--real')){
  process.stdout.write(JSON.stringify({mode:'list_only',cases:semanticCases.map(c=>c.id),selected:cases.length,repeat},null,2)+'\n');
  process.exit(0);
}
const home=process.env.AI_BRIDGE_CODEX_HOME?.trim()||join(process.env.USERPROFILE||homedir(),'.rivastock-ai-bridge','codex');
if(!existsSync(home)){
  process.stdout.write(JSON.stringify({mode:'preflight_failed',reason:'bridge_home_missing',planned:cases.length*repeat,attempted:0,evaluated:0,model_evaluated:0},null,2)+'\n');
  process.stderr.write('No existe CODEX_HOME local. No se ejecutó ningún caso real.\n');process.exit(2);
}
const provider=new CodexLocalProvider(process.env.CODEX_CLI_PATH?.trim()||'',home,join(tmpdir(),'rivastock-semantic-eval'));
const datasetHash=semanticDatasetHash(await readFile(new URL('./cases.ts',import.meta.url)));
const started=new Date().toISOString();
const results:Array<{id:string;repetition:number;path:'provider'|'deterministic_guard';passed:boolean;missing:string[];forbidden:string[];answer:string|null;latency_ms:number;provider_ms:number|null;usage:ProviderUsage|null;error?:string}>=[];
let providerFailed=false;
let executionFailed=false;
outer:for(let repetition=1;repetition<=repeat;repetition++){
  for(const item of cases){
    let providerCalled=false;
    let providerMs:number|null=null,usage:ProviderUsage|null=null;
    const began=performance.now();
    if(args.includes('--progress')) process.stderr.write(`Evaluando ${item.id} (${repetition}/${repeat})\n`);
    try{
      const history=item.history??[];
      const answer=await answerTurn({question:item.question,retrievalQuestion:contextualQuestion(item.question,history),
        history,products:item.products??[],sources:item.sources??[],rules:item.rules??[],model:'codex-luna',
        catalogPriceIdentity:true,forceGeneration:true,
        generateCodex:async({prompt,model,signal,effort})=>{
          providerCalled=true;
          const started=performance.now();
          try {
            return (await provider.execute(prompt,signal,'',{
              model_id:model,reasoning_effort:effort??'xhigh',safe_text_only:true,plain_text:true,codex_security:DEFAULT_CODEX_SECURITY,
              onProviderUsage:reported=>{usage=reported;},
            })).output;
          } finally { providerMs=Math.round(performance.now()-started); }
        },
      });
      results.push({id:item.id,repetition,path:providerCalled?'provider':'deterministic_guard',answer,...scoreAnswer(item,answer),
        latency_ms:Math.round(performance.now()-began),provider_ms:providerMs,usage});
    }catch(error){
      executionFailed=true;providerFailed=providerCalled;
      results.push({id:item.id,repetition,path:providerCalled?'provider':'deterministic_guard',answer:null,passed:false,missing:[],forbidden:[],
        latency_ms:Math.round(performance.now()-began),provider_ms:providerMs,usage,
        error:providerCalled?'provider_execution_failed':'evaluation_failed'});
      break outer;
    }
  }
}
const passed=results.filter(r=>r.passed).length;
const evaluated=results.filter(r=>!r.error).length;
const criticalFailures=results.filter(r=>!r.error&&!r.passed&&isCriticalCase(r.id)).map(r=>r.id);
const emptyAnswers=results.filter(r=>!r.answer?.trim()).map(r=>r.id);
const passRate=evaluated?passed/evaluated:null;
const paths=summarizeSemanticPaths(results);
const providerTimes=results.filter(r=>r.path==='provider'&&!r.error&&r.provider_ms!==null).map(r=>r.provider_ms!).sort((a,b)=>a-b);
const percentile=(p:number)=>providerTimes.length?providerTimes[Math.ceil(providerTimes.length*p)-1]:null;
const usages=results.flatMap(r=>r.usage?[r.usage]:[]);
const tokenTotals=usages.length?usages.reduce((a,u)=>({input_tokens:a.input_tokens+u.input_tokens,
  cached_input_tokens:a.cached_input_tokens+u.cached_input_tokens,cache_write_input_tokens:a.cache_write_input_tokens+u.cache_write_input_tokens,
  output_tokens:a.output_tokens+u.output_tokens,reasoning_output_tokens:a.reasoning_output_tokens+u.reasoning_output_tokens}),
  {input_tokens:0,cached_input_tokens:0,cache_write_input_tokens:0,output_tokens:0,reasoning_output_tokens:0}):null;
process.stdout.write(JSON.stringify({mode:'real_provider',model:'gpt-6-luna',effort:'xhigh',dataset_sha256:datasetHash,
  started_at:started,completed_at:new Date().toISOString(),planned:cases.length*repeat,attempted:results.length,evaluated,passed,
  pass_rate:passRate,...paths,provider_latency_ms:{samples:providerTimes.length,p50:percentile(.5),p95:percentile(.95)},
  token_usage:{reported_samples:usages.length,totals:tokenTotals},target_pass_rate:0.95,critical_failures:criticalFailures,
  empty_answers:emptyAnswers,integral_acceptance:false,
  provider_failed:providerFailed,execution_failed:executionFailed,rubric:'regex_facts_and_decisions_v3',results},null,2)+'\n');
if(executionFailed||criticalFailures.length>0||emptyAnswers.length>0||evaluated!==cases.length*repeat||passRate===null||passRate<0.95
  ||paths.model_pass_rate===null||paths.model_pass_rate<0.95)process.exitCode=1;
