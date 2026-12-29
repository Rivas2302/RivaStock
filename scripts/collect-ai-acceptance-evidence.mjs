import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const matrixPath = 'docs/ai/MATRIZ_ACEPTACION_IA_UNIFICADA_LUNA.md';

export function parseMatrix(markdown) {
  const scenarios = [...markdown.matchAll(/^\|\s*(\d+)\s*\|\s*([^|]+)\|\s*([A-Z]\d+)\s*\|\s*([^|]+)\|/gm)]
    .map(([, number, name, reference, status]) => ({ number: Number(number), name: name.trim(), reference, status: status.trim() }));
  if (scenarios.length !== 100 || scenarios.some((s, i) => s.number !== i + 1)) throw new Error('La matriz debe contener los escenarios 1 a 100 en orden.');
  const references = new Map();
  for (const [, code, description] of markdown.matchAll(/^- ([A-Z]\d+) · (.+)$/gm)) {
    const paths = [...description.matchAll(/`([^`]+)`/g)].map(match => match[1]);
    if (references.has(code)) throw new Error('Referencia duplicada: ' + code);
    references.set(code, paths);
  }
  for (const scenario of scenarios) if (!references.get(scenario.reference)?.length) throw new Error('Falta evidencia para ' + scenario.number);
  return { scenarios, references };
}

export function suiteKind(path) {
  if (path === 'tools/rivastock-ai-bridge/test/benchmark-queue.ts') return 'benchmark';
  if (/^tools\/rivastock-ai-bridge\/test\/.+\.test\.(?:ts|mjs)$/.test(path)) return 'node-ts';
  if (/^scripts\/.+\.mjs$/.test(path)) return 'node';
  if (/^src\/.+\.test\.(?:tsx?|mjs)$/.test(path)) return 'vitest';
  return 'not_run';
}

export function parseTapCounts(output) {
  const count = key => Number(output.match(new RegExp('^# ' + key + ' (\\d+)$', 'm'))?.[1] ?? NaN);
  const total = count('tests'), passed = count('pass'), failed = count('fail'), skipped = count('skipped');
  return [total, passed, failed, skipped].every(Number.isFinite) ? { total, passed, failed, skipped } : null;
}

async function main() {
  const args = process.argv.slice(2);
  const outputPath = args.includes('--output') ? args[args.indexOf('--output') + 1] : null;
  const only = args.includes('--only') ? args[args.indexOf('--only') + 1]?.split(',') : null;
  if (args.includes('--output') && !outputPath || args.includes('--only') && !only?.length) throw new Error('Argumento incompleto.');
  const markdown = await readFile(matrixPath, 'utf8');
  const { scenarios, references } = parseMatrix(markdown);
  if (only?.some(code => !references.has(code))) throw new Error('Referencia desconocida.');
  const codes = only ?? [...references.keys()];
  const paths = [...new Set(codes.flatMap(code => references.get(code)))];
  const temp = await mkdtemp(join(tmpdir(), 'rivastock-acceptance-'));
  const suites = [];
  try {
    for (const [index, path] of paths.entries()) {
      const kind = suiteKind(path);
      if (kind === 'not_run') { suites.push({ path, kind, status: 'not_run', reason: 'Requiere ejecución específica.' }); continue; }
      const jsonPath = join(temp, index + '.json');
      const command = kind === 'benchmark' ? ['--import', 'tsx', resolve(path)]
        : kind === 'node-ts' ? ['--import', 'tsx', '--test', '--test-reporter=tap', resolve(path)]
        : kind === 'node' ? ['--import', 'tsx', '--test', '--test-reporter=tap', resolve(path)]
        : [resolve('node_modules/vitest/vitest.mjs'), 'run', path, '--reporter=json', '--outputFile=' + jsonPath, '--maxWorkers=2'];
      const result = spawnSync(process.execPath, command, { cwd: kind === 'node-ts' || kind === 'benchmark' ? resolve('tools/rivastock-ai-bridge') : process.cwd(),
        encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
        env: { ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP'].flatMap(key =>
          process.env[key] ? [[key, process.env[key]]] : [])), HOME: temp, USERPROFILE: temp,
          VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_public_key' } });
      let counts = null, measurement = null;
      if (kind === 'benchmark') {
        try {
          const report = JSON.parse(result.stdout);
          if ([1, 5, 10, 25].every(n => report.results.some(row => row.conversations === n && Number.isFinite(row.total_p95_ms)))) {
            measurement = report;
          }
        } catch { /* Invalid benchmark output. */ }
      }
      else if (kind === 'vitest') {
        try {
          const report = JSON.parse(await readFile(jsonPath, 'utf8'));
          counts = { total: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests,
            skipped: report.numPendingTests + (report.numTodoTests ?? 0) };
        } catch { /* A failed runner may not produce a report. */ }
      } else counts = parseTapCounts(result.stdout ?? '');
      const status = kind === 'benchmark' ? (result.status === 0 && measurement ? 'measured' : 'failed')
        : result.status === 0 && counts?.total > 0 && counts.failed === 0
          ? (counts.skipped ? 'passed_with_skips' : 'passed') : 'failed';
      const sha256 = createHash('sha256').update(await readFile(path)).digest('hex');
      suites.push({ path, kind, status, counts, sha256, ...(measurement ? { measurement } : {}),
        ...(result.error ? { reason: result.error.code ?? 'runner_error' } : {}) });
      process.stderr.write(`${status} ${path}\n`);
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
  const byPath = new Map(suites.map(s => [s.path, s]));
  const baseTree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).stdout?.trim() || null;
  const report = { scope: 'component_suites_only', integral_acceptance: false, base_tree: baseTree,
    matrix_sha256: createHash('sha256').update(markdown).digest('hex'), suites,
    scenarios: scenarios.map(s => ({ number: s.number, reference: s.reference, integral_status: s.status,
      related_suites: references.get(s.reference).map(path => ({ path, status: byPath.get(path)?.status ?? 'not_run' })) })) };
  const json = JSON.stringify(report, null, 2) + '\n';
  if (outputPath) await writeFile(outputPath, json); else process.stdout.write(json);
  if (suites.some(s => s.status === 'failed')) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
