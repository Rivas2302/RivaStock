import { performance } from 'node:perf_hooks';
import { mandatoryRules, selectContextItems } from '../src/omnichannel/contextBudget.ts';

// Synthetic local microbenchmark of context selection only. No model or network.
const results = [];
for (const concurrency of [1, 5, 10, 25]) {
  const elapsed: number[] = [];
  const cpu = process.cpuUsage();
  const start = performance.now();
  const jobs = Array.from({ length: concurrency * 20 }, (_, i) => i);
  let cursor = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < jobs.length) {
      const index = cursor++;
      const t = performance.now();
      const rules = mandatoryRules(Array.from({ length: index === 0 ? 100 : 45 }, (_, n) => 'Regla ' + n));
      const products = Array.from({ length: 12 }, (_, n) => ({ id: n, name: 'Auricular ' + n, price: 12000 + n }));
      selectContextItems(products, Math.max(2, 64000 - Buffer.byteLength(JSON.stringify(rules))));
      elapsed.push(performance.now() - t);
      await Promise.resolve();
    }
  }));
  elapsed.sort((a,b) => a-b);
  const usage = process.cpuUsage(cpu);
  const percentile = (p: number) => Number(elapsed[Math.min(elapsed.length-1, Math.ceil(elapsed.length*p)-1)].toFixed(3));
  results.push({ concurrency, samples: elapsed.length, wall_ms: Number((performance.now()-start).toFixed(2)),
    median_ms: percentile(.5), p95_ms: percentile(.95), cpu_ms: (usage.user+usage.system)/1000,
    rss_mib: Math.round(process.memoryUsage().rss/1024/1024), errors: 0 });
}
console.log(JSON.stringify({ scope: 'Selección local sintética, sin modelo ni red', results }, null, 2));
