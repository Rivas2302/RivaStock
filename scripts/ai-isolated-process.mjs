import { spawn, spawnSync } from 'node:child_process';

// Bound the entire disposable CLI process tree, including Docker CLI children.
// Closing pipes on timeout avoids waiting indefinitely for inherited handles.
export function runBoundedProcess(executable, args, { env, timeout, maxBytes = 16 * 1024 * 1024 }) {
  return new Promise(resolve => {
    const child = spawn(executable, args, { env, windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [], stderr = [];
    let size = 0, finished = false;
    const finish = result => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ...result, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    };
    const abort = code => {
      if (finished) return;
      if (child.pid) {
        if (process.platform === 'win32') {
          spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 15000, stdio: 'ignore' });
          child.kill('SIGKILL');
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
      }
      child.stdout?.destroy(); child.stderr?.destroy();
      finish({ status: null, error: { code }, signal: null });
    };
    const collect = list => chunk => {
      size += chunk.length;
      if (size > maxBytes) { abort('ENOBUFS'); return; }
      list.push(chunk);
    };
    const timer = setTimeout(() => abort('ETIMEDOUT'), timeout);
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));
    child.once('error', error => finish({ status: null, error, signal: null }));
    child.once('close', (status, signal) => finish({ status, signal }));
  });
}
