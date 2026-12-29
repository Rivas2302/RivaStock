import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runner = fileURLToPath(new URL('./run.ts', import.meta.url));

// The evaluator emits JSON even when the Bridge home is missing. Never print
// provider output or stderr to the terminal.
function invoke(args) {
  return new Promise(resolveResult => {
    execFile(process.execPath, ['--import', 'tsx', runner, '--real', ...args],
      { cwd:resolve(dirname(runner), '../..'), windowsHide:true, timeout:70 * 60_000, maxBuffer:8 * 1024 * 1024 },
      (error, stdout) => {
        let report;
        try { report = JSON.parse(stdout); } catch { report = { mode:'runner_failed', reason:'invalid_or_missing_report' }; }
        resolveResult({ exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0, report });
      });
  });
}

export async function runValidation({ invokeRunner = invoke, outputDirectory }) {
  await mkdir(outputDirectory, { recursive:true, mode:0o700 });
  const runDirectory = join(outputDirectory, new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID());
  await mkdir(runDirectory, { mode:0o700 });
  const save = (name, data) => writeFile(join(runDirectory, name), JSON.stringify(data, null, 2) + '\n', { flag:'wx', mode:0o600 });
  const sample = await invokeRunner(['--case', 'price-rosa']);
  await save('preflight.json', sample.report);
  let full = null;
  if (sample.report.mode === 'real_provider' && sample.report.model_evaluated === 1 && !sample.report.execution_failed) {
    full = await invokeRunner(['--limit', '24', '--progress']);
    await save('semantic-24.json', full.report);
  }
  const report = full?.report;
  const passed = full?.exitCode === 0 && report?.mode === 'real_provider' && report.planned === 24
    && report.evaluated === 24 && report.model_evaluated === 23 && report.deterministic_evaluated === 1
    && report.model_pass_rate >= 0.95 && report.pass_rate >= 0.95
    && Array.isArray(report.empty_answers) && report.empty_answers.length === 0
    && Array.isArray(report.results) && report.results.length === 24
    && new Set(report.results.map(r => r.id)).size === 24
    && report.results.every(r => typeof r.answer === 'string' && r.answer.trim() &&
      (r.path === 'provider' || (r.path === 'deterministic_guard' && r.id === 'contradictory-policy')))
    && report.results.filter(r => r.path === 'provider').length === 23
    && !report.execution_failed && Array.isArray(report.critical_failures) && report.critical_failures.length === 0;
  const summary = { status:!full ? 'blocked' : passed ? 'completed' : 'failed',
    preflight_reason:sample.report.reason ?? (sample.report.execution_failed ? 'execution_failed' : null),
    preflight_exit:sample.exitCode, full_exit:full?.exitCode ?? null,
    planned:report?.planned ?? 24, model_evaluated:report?.model_evaluated ?? 0,
    deterministic_evaluated:report?.deterministic_evaluated ?? 0,
    model_pass_rate:report?.model_pass_rate ?? null, critical_failures:report?.critical_failures ?? [],
    empty_answers:report?.empty_answers ?? null,
    provider_latency_ms:report?.provider_latency_ms ?? null, token_usage:report?.token_usage ?? null,
    integral_acceptance:false };
  await save('summary.json', summary);
  return { runDirectory, summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--output-directory' || !args[1])) {
    process.stderr.write('Uso: node validate-real.mjs [--output-directory CARPETA]\n'); process.exit(2);
  }
  const outputDirectory = args[1] ? resolve(args[1]) : join(homedir(), '.rivastock-ai-bridge', 'validation');
  const { runDirectory, summary } = await runValidation({ outputDirectory });
  process.stdout.write(JSON.stringify({ runDirectory, ...summary }, null, 2) + '\n');
  if (summary.status !== 'completed') process.exitCode = summary.status === 'blocked' ? 2 : 1;
}
