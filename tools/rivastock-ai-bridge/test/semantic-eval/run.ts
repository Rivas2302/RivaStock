import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerTurn } from '../../src/omnichannel/answerTurn.ts';
import { contextualQuestion } from '../../src/omnichannel/context.ts';
import { CodexLocalProvider } from '../../src/providers.ts';
import { DEFAULT_CODEX_SECURITY } from '../../src/types.ts';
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
if(!existsSync(home)){process.stderr.write('No existe CODEX_HOME local. No se ejecutó ningún caso real.\n');process.exit(2);}
const provider=new CodexLocalProvider(process.env.CODEX_CLI_PATH?.trim()||'',home,join(tmpdir(),'rivastock-semantic-eval'));
const datasetHash=createHash('sha256').update(await readFile(new URL('./cases.ts',import.meta.url))).digest('hex');
const started=new Date().toISOString();
const results:Array<{id:string;repetition:number;path:'provider'|'deterministic_guard';passed:boolean;missing:string[];forbidden:string[];answer:string|null;error?:string}>=[];
let providerFailed=false;
let executionFailed=false;
outer:for(let repetition=1;repetition<=repeat;repetition++){
  for(const item of cases){
    let providerCalled=false;
    try{
      const history=item.history??[];
      const answer=await answerTurn({question:item.question,retrievalQuestion:contextualQuestion(item.question,history),
        history,products:item.products??[],sources:item.sources??[],rules:item.rules??[],model:'codex-luna',
        catalogPriceIdentity:true,forceGeneration:true,
        generateCodex:async({prompt,model,signal,effort})=>{
          providerCalled=true;
          return (await provider.execute(prompt,signal,'',{
            model_id:model,reasoning_effort:effort??'xhigh',safe_text_only:true,plain_text:true,codex_security:DEFAULT_CODEX_SECURITY,
          })).output;
        },
      });
      results.push({id:item.id,repetition,path:providerCalled?'provider':'deterministic_guard',answer,...scoreAnswer(item,answer)});
    }catch(error){
      executionFailed=true;providerFailed=providerCalled;
      results.push({id:item.id,repetition,path:providerCalled?'provider':'deterministic_guard',answer:null,passed:false,missing:[],forbidden:[],
        error:error instanceof Error?error.message:'Error de proveedor'});
      break outer;
    }
  }
}
const passed=results.filter(r=>r.passed).length;
const evaluated=results.filter(r=>!r.error).length;
const criticalFailures=results.filter(r=>!r.error&&!r.passed&&isCriticalCase(r.id)).map(r=>r.id);
const passRate=evaluated?passed/evaluated:null;
const paths=summarizeSemanticPaths(results);
process.stdout.write(JSON.stringify({mode:'real_provider',model:'gpt-6-luna',effort:'xhigh',dataset_sha256:datasetHash,
  started_at:started,completed_at:new Date().toISOString(),planned:cases.length*repeat,attempted:results.length,evaluated,passed,
  pass_rate:passRate,...paths,target_pass_rate:0.95,critical_failures:criticalFailures,integral_acceptance:false,
  provider_failed:providerFailed,execution_failed:executionFailed,rubric:'regex_facts_and_decisions_v1',results},null,2)+'\n');
if(executionFailed||criticalFailures.length>0||evaluated!==cases.length*repeat||passRate===null||passRate<0.95
  ||paths.model_pass_rate===null||paths.model_pass_rate<0.95)process.exitCode=1;
