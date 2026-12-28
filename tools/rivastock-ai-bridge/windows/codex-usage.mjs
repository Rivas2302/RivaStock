import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const targets = {
  'win32-x64': ['codex-win32-x64', 'x86_64-pc-windows-msvc'],
  'win32-arm64': ['codex-win32-arm64', 'aarch64-pc-windows-msvc'],
  'linux-x64': ['codex-linux-x64', 'x86_64-unknown-linux-musl'],
  'linux-arm64': ['codex-linux-arm64', 'aarch64-unknown-linux-musl'],
  'darwin-x64': ['codex-darwin-x64', 'x86_64-apple-darwin'],
  'darwin-arm64': ['codex-darwin-arm64', 'aarch64-apple-darwin'],
};

export function codexCommand(override = '') {
  if (override) return override;
  const target = targets[process.platform + '-' + process.arch];
  if (!target) throw new Error('Plataforma no compatible.');
  let vendor;
  try { vendor = join(dirname(require.resolve('@openai/' + target[0] + '/package.json')), 'vendor'); }
  catch { vendor = join(dirname(require.resolve('@openai/codex/package.json')), 'vendor'); }
  const path = join(vendor, target[1], 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  if (!existsSync(path)) throw new Error('Codex CLI no disponible.');
  return path;
}

export function codexEnvironment(home, source = process.env) {
  const allowed = new Set(['PATH','SYSTEMROOT','WINDIR','USERPROFILE','HOMEDRIVE','HOMEPATH','HOME','TEMP','TMP',
    'APPDATA','LOCALAPPDATA','PROGRAMDATA','PATHEXT','LANG','LC_ALL','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY']);
  return { ...Object.fromEntries(Object.entries(source).filter(([key, value]) =>
    allowed.has(key.toUpperCase()) && typeof value === 'string')), CODEX_HOME: home };
}

export function publicAccount(result) {
  const a = result?.account;
  const empty = { email: null, plan: null };
  if (a === null && result?.requiresOpenaiAuth === true) return { state: 'signed_out', ...empty };
  if (a?.type === 'apiKey') return { state: 'api_key', ...empty };
  if (a?.type !== 'chatgpt') return { state: 'unavailable', ...empty };
  const email = typeof a.email === 'string' && a.email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email) ? a.email : null;
  const plan = typeof a.planType === 'string' && /^[a-z0-9_]{1,48}$/.test(a.planType) ? a.planType : null;
  return { state: 'chatgpt', email, plan };
}

export function publicLimits(result) {
  const bucket = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  if (!bucket || typeof bucket !== 'object') return { windows: [], allowed: null };
  const windows = [bucket.primary, bucket.secondary].flatMap(w => {
    if (!w || !Number.isFinite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent > 1000) return [];
    const minutes = Number.isSafeInteger(w.windowDurationMins) && w.windowDurationMins > 0 && w.windowDurationMins <= 525600 ? w.windowDurationMins : null;
    const resets = Number.isSafeInteger(w.resetsAt) && w.resetsAt > 0 && w.resetsAt < 4102444800 ? w.resetsAt : null;
    return [{ used_percent: Math.min(100, w.usedPercent), window_minutes: minutes, resets_at: resets }];
  });
  return { windows, allowed: typeof result.ordinaryUsageAllowed === 'boolean' ? result.ordinaryUsageAllowed : null };
}

export async function readCodexUsage({ home, executable = '', env = process.env, timeout = 20000 }) {
  const unavailable = { state: 'unavailable', email: null, plan: null, windows: [], allowed: null };
  let command;
  try { command = codexCommand(executable); } catch { return unavailable; }
  return new Promise(resolve => {
    let child;
    try { child = spawn(command, ['app-server', '--stdio'], { env: codexEnvironment(home, env),
      shell: false, windowsHide: true, stdio: ['pipe','pipe','ignore'] }); }
    catch { resolve(unavailable); return; }
    let buffer = '', done = false, account = unavailable;
    const finish = value => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const fallback = setTimeout(() => resolve(value), 2000);
      child.once('close', () => { clearTimeout(fallback); resolve(value); });
      child.stdin.destroy();
      child.kill();
    };
    const timer = setTimeout(() => finish(account), timeout);
    const send = value => child.stdin.write(JSON.stringify(value) + '\n');
    child.on('error', () => finish(account));
    child.on('exit', () => finish(account));
    child.stdin.on('error', () => finish(account));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 262144) { finish(account); return; }
      let end;
      while (!done && (end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (!message || typeof message !== 'object') continue;
        if (message.id === 1) {
          if (!message.result) { finish(account); return; }
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/read', params: { refreshToken: false } });
        } else if (message.id === 2) {
          account = { ...unavailable, ...publicAccount(message.result) };
          if (account.state !== 'chatgpt') { finish(account); return; }
          send({ id: 3, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } });
        } else if (message.id === 3) finish({ ...account, ...publicLimits(message.result) });
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'rivastock_bridge', title: null, version: '1' }, capabilities: null } });
  });
}
