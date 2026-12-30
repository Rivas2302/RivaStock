import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const usageKeys = ['input_tokens','cached_input_tokens','cache_write_input_tokens','output_tokens','reasoning_output_tokens'];
const number = x => Number.isFinite(x) && x >= 0;

// Nearest-rank percentiles. An absent value is never counted as zero.
export function distribution(values) {
  const sorted=values.filter(number).sort((a,b)=>a-b);
  const at=p=>sorted.length?sorted[Math.ceil(p*sorted.length)-1]:null;
  return {samples:sorted.length,p50:at(.5),p95:at(.95),min:sorted[0]??null,max:sorted.at(-1)??null};
}

// Read only the aggregate fields needed for closure. Never return answers or prompts.
export function summarizeSemanticReport(report) {
  if(report?.mode!=='real_provider'||report.model!=='gpt-6-luna'||report.effort!=='xhigh'
    ||!/^[a-f0-9]{64}$/i.test(report.dataset_sha256??'')||!Array.isArray(report.results)||!report.results.length)
    throw new Error('invalid_semantic_report');
  const rows=report.results;
  if(rows.some(r=>!r||typeof r.id!=='string'||!Number.isInteger(r.repetition)||r.repetition<1
    ||!['provider','deterministic_guard'].includes(r.path)||typeof r.passed!=='boolean')
    ||new Set(rows.map(r=>`${r.id}:${r.repetition}`)).size!==rows.length) throw new Error('invalid_semantic_rows');
  const model=rows.filter(r=>r.path==='provider'&&!r.error);
  const guards=rows.filter(r=>r.path==='deterministic_guard'&&!r.error);
  const usage=model.filter(r=>r.usage&&usageKeys.every(k=>Number.isSafeInteger(r.usage[k])&&r.usage[k]>=0));
  const totals=usage.length?Object.fromEntries(usageKeys.map(k=>[k,usage.reduce((sum,r)=>sum+r.usage[k],0)])):null;
  const failures=rows.filter(r=>r.error||!r.passed||typeof r.answer!=='string'||!r.answer.trim());
  return {model:report.model,effort:report.effort,dataset_sha256:report.dataset_sha256,
    rows:rows.length,model_samples:model.length,model_passed:model.filter(r=>r.passed).length,
    deterministic_samples:guards.length,deterministic_passed:guards.filter(r=>r.passed).length,
    failed_or_empty:failures.length,critical_failures:Array.isArray(report.critical_failures)?report.critical_failures.length:null,
    provider_failed:report.provider_failed===true||report.execution_failed===true,
    latency_ms:{turn:distribution(model.map(r=>r.latency_ms)),provider:distribution(model.map(r=>r.provider_ms))},
    token_usage:{reported_samples:usage.length,totals},
    // Keep identities for pairing in memory only, never in the output.
    pairing:rows.map(r=>`${r.id}:${r.repetition}:${r.path}`).sort()};
}

export function compareSemanticReports(current,baseline) {
  const comparable=current.model===baseline.model&&current.effort===baseline.effort
    &&current.dataset_sha256===baseline.dataset_sha256&&JSON.stringify(current.pairing)===JSON.stringify(baseline.pairing)
    &&!current.provider_failed&&!baseline.provider_failed&&!current.failed_or_empty&&!baseline.failed_or_empty;
  if(!comparable) return {status:'not_comparable'};
  const delta=(a,b)=>number(a)&&number(b)&&b>0?Math.round((a-b)*1000/b)/10:null;
  return {status:'paired_cases_environment_requires_review',
    provider_p50_change_pct:delta(current.latency_ms.provider.p50,baseline.latency_ms.provider.p50),
    provider_p95_change_pct:delta(current.latency_ms.provider.p95,baseline.latency_ms.provider.p95),
    turn_p50_change_pct:delta(current.latency_ms.turn.p50,baseline.latency_ms.turn.p50),
    turn_p95_change_pct:delta(current.latency_ms.turn.p95,baseline.latency_ms.turn.p95),
    token_change_pct:current.token_usage.reported_samples===current.model_samples
      &&baseline.token_usage.reported_samples===baseline.model_samples
      &&current.token_usage.totals&&baseline.token_usage.totals
      ?Object.fromEntries(usageKeys.map(k=>[k,delta(current.token_usage.totals[k],baseline.token_usage.totals[k])])):null};
}

export function publicSummary(summary) { const {pairing,...rest}=summary; return rest; }

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if(args.length<1||args.length>2) {process.stderr.write('Uso: node scripts/ai-closure-metrics.mjs INFORME [BASE]\n');process.exit(2);}
  try {
    const read=async p=>summarizeSemanticReport(JSON.parse(await readFile(p,'utf8')));
    const current=await read(args[0]),baseline=args[1]?await read(args[1]):null;
    process.stdout.write(JSON.stringify({current:publicSummary(current),baseline:baseline?publicSummary(baseline):null,
      comparison:baseline?compareSemanticReports(current,baseline):{status:'baseline_missing'},
      missing:['queue_and_server_stages','load_and_hardware','repetition_and_corrections_per_100']},null,2)+'\n');
    if(current.failed_or_empty||current.provider_failed||current.critical_failures!==0||!current.model_samples)process.exitCode=1;
  } catch {process.stderr.write('Informe inválido o inaccesible.\n');process.exitCode=2;}
}
