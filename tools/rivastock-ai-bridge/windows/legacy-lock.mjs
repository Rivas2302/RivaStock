import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// The worker uses proper-lockfile with stale=30s and refresh=10s.
// Allow its own lock acquisition to reclaim an abandoned directory.
const LEGACY_LOCK_GRACE_MS = 60_000;

export class LegacyLockError extends Error {
  constructor() {
    super('Hay un bloqueo activo o no reconocido del Bridge. Cerrá el Bridge anterior y volvé a intentar. Tus sesiones se conservan.');
  }
}

export async function checkLegacyWorkerLock(state, now = Date.now) {
  const lock = join(state, 'worker.lock');
  let info;
  try { info = await lstat(lock); }
  catch (error) { if (error.code === 'ENOENT') return 'absent'; throw error; }
  if (!info.isDirectory() || info.isSymbolicLink() || (await readdir(lock)).length !== 0
    || now() - info.mtimeMs <= LEGACY_LOCK_GRACE_MS) throw new LegacyLockError();
  // Leave the lock in place. proper-lockfile performs the atomic stale-lock recovery
  // when the new worker acquires it, and detects a compromised lock in older workers.
  return 'stale';
}
