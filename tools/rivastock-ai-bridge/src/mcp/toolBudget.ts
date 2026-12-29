// Bound tool work per assistant turn, including concurrent requests.
export function createToolBudget(options: { calls?: number; concurrent?: number; durationMs?: number; now?: () => number } = {}) {
  const calls = options.calls ?? 24;
  const concurrent = options.concurrent ?? 4;
  const duration = options.durationMs ?? 180_000;
  if (![calls, concurrent, duration].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Límite de herramientas inválido.');
  const now = options.now ?? (() => performance.now());
  const started = now();
  let used = 0, active = 0;
  return {
    acquire(): { ok: true; release: () => void } | { ok: false; reason: 'time' | 'total' | 'concurrency' } {
      if (now() - started >= duration) return { ok: false, reason: 'time' };
      if (used >= calls) return { ok: false, reason: 'total' };
      if (active >= concurrent) return { ok: false, reason: 'concurrency' };
      used++; active++;
      let released = false;
      return { ok: true, release: () => { if (!released) { released = true; active--; } } };
    },
  };
}
