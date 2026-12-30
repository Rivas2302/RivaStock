import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve, join } from 'node:path';

// CI checks only the prepared SQL flows. Integral acceptance remains pending.
const expected=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,36,47,49,52,58,59,60,77,81,85,86,87,88,89,90,91,92,93,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,37,38,40,41,42,44,45,46,48,50,51,53,54,55,56,57,61,62,63,64,65,66,67,68,
  39,43,69,70,71,72,73,74,75,76,78,79,80,82,83,84,94,95,96,97,98,99,100].sort((a,b)=>a-b);
const result=spawnSync(process.execPath,['--import','tsx','scripts/validate-ai-isolated.mjs','--run','--browser'],{
  encoding:'utf8',windowsHide:true,timeout:45*60_000,maxBuffer:4*1024*1024
});
try {
  if(![1,2].includes(result.status)) throw new Error('runner_exit');
  if(!result.stdout?.trim()) throw new Error('runner_no_report');
  const summary=JSON.parse(result.stdout);
  const dir=resolve(homedir(),'.rivastock-ai-bridge','validation','integral');
  const file=resolve(summary.report);
  if(dirname(file)!==dir||!/^[-a-f0-9]+\.json$/.test(file.split(/[\\/]/).at(-1))) throw new Error('invalid_report_path');
  const report=JSON.parse(await readFile(file,'utf8'));
  if(report.environment.status!=='completed'||report.environment.cleanup||report.integral_acceptance!==false
    ||report.scenarios.length!==100) {
    process.stderr.write(JSON.stringify({environment:report.environment.status,reason:report.environment.reason??null,
      cleanup:report.environment.cleanup??null,diagnostic:report.environment.diagnostic??null})+'\n');
    throw new Error('invalid_report');
  }
  const passed=report.scenarios.filter(s=>s.isolated.status==='passed_isolated_flow').map(s=>s.number).sort((a,b)=>a-b);
  if(result.status!==2||report.browser.status!=='passed_isolated_flow'||!['passed_isolated_flow','blocked'].includes(report.scheduler.status)||JSON.stringify(passed)!==JSON.stringify(expected)||report.scenarios.some(s=>s.isolated.status==='failed'
    ||s.integral_status!=='pending')) {
    const failed=report.scenarios.filter(s=>s.isolated.status==='failed').map(s=>({number:s.number,reason:s.isolated.reason,
      line:s.isolated.line??null,sqlstate:s.isolated.sqlstate??null,kind:s.isolated.kind??null,object:s.isolated.object??null}));
    process.stderr.write(JSON.stringify({failed,passed,browser:{status:report.browser.status,reason:report.browser.reason??null,stage:report.browser.stage??null,diagnostic:report.browser.diagnostic??null},scheduler:report.scheduler})+'\n');
    throw new Error('isolated_checks_failed');
  }
  process.stdout.write(JSON.stringify({scope:'partial_sql_and_browser',passed:passed.length,browser:report.browser.status,scheduler:report.scheduler.status,integral_acceptance:false})+'\n');
  await rm(file);
} catch(error) {
  // Never print raw subprocess output, connection strings or credentials.
  const safeCodes=new Set(['runner_exit','runner_no_report','invalid_report_path','invalid_report','isolated_checks_failed']);
  const runnerReason=result.stderr?.match(/Validación bloqueada: ([a-z_]+(?::[a-z]+)?)/)?.[1];
  const diagnostic=result.stderr?.match(/Diagnostic: ([a-z_]+:(?:ENOENT|EACCES|EPERM|ENOSPC|EINVAL|other))/)?.[1];
  const location=result.stderr?.match(/Location: ((?:TypeError|RangeError|Error|SyntaxError|other)(?: (?:validate-ai-isolated|ai-isolated-safety|collect-ai-acceptance-evidence)\.mjs:\d+:\d+)*)/)?.[1];
  process.stderr.write(JSON.stringify({stage:safeCodes.has(error.message)?error.message:'report_read_failed',
    exit:result.status,spawn_error:result.error?.code??null,runner_reason:runnerReason??null,diagnostic:diagnostic??null,location:location??null})+'\n');
  process.stderr.write('Isolated SQL CI blocked or failed. No integral acceptance was granted.\n');
  process.exitCode=1;
}
