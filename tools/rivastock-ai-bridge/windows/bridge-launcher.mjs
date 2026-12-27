import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFile, cp, lstat, mkdir, readFile, rename, rm, rmdir, stat, statfs, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { checkLegacyWorkerLock, LegacyLockError } from './legacy-lock.mjs';
import { compareVersions, downloadBounded, extractPackage, LAUNCHER_VERSION, shouldInstallUpdate, verifyManifest, verifyPackage } from './update-core.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const defaultRoot = () => join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'RivaStock', 'AI-Bridge');
export const defaultState = () => join(homedir(), '.rivastock-ai-bridge');
const PROFILES = ['savings', 'balanced', 'performance'];
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const jitter = ms => Math.round(ms * (0.9 + Math.random() * 0.2));
const safeError = () => 'La operación del Bridge falló. Revisá el diagnóstico local.';

async function json(path, fallback = null) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2), { flag: 'wx' });
  try { await rename(temporary, path); }
  catch (error) { await rm(temporary, { force: true }); throw error; }
}

async function recordUpdate(state, version, result) {
  const path = join(state, 'update-history.json');
  const history = await json(path, []);
  await atomicJson(path, [{ version, result, at: new Date().toISOString() }, ...history].slice(0, 10));
}

function versionDirectory(root, version) {
  compareVersions(version, version);
  return join(root, 'versions', version);
}

function parseConfig(text) {
  return Object.fromEntries(text.split(/\r?\n/).filter(line => /^[A-Z_][A-Z0-9_]*=/.test(line))
    .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).trim()]));
}

async function readConfig(state) {
  const config = parseConfig(await readFile(join(state, 'bridge.env'), 'utf8'));
  if (!config.AI_BRIDGE_ENDPOINT?.startsWith('https://') || !config.AI_BRIDGE_TOKEN
    || !/^[a-f0-9-]{36}$/i.test(config.AI_BRIDGE_WORKER_ID || '')) {
    throw new Error('Configuración de vínculo inválida.');
  }
  return config;
}

async function action(config, name) {
  const response = await fetch(config.AI_BRIDGE_ENDPOINT, {
    method: 'POST', redirect: 'error',
    headers: { authorization: 'Bearer ' + config.AI_BRIDGE_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ action: name, worker_id: config.AI_BRIDGE_WORKER_ID }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('No se pudo reservar la actualización.');
  return response.json();
}

async function syncControl(config, report, ack) {
  const response = await fetch(config.AI_BRIDGE_ENDPOINT, {
    method: 'POST', redirect: 'error',
    headers: { authorization: 'Bearer ' + config.AI_BRIDGE_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'worker_bridge_control', worker_id: config.AI_BRIDGE_WORKER_ID, report, ack }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('No se pudo sincronizar el control.');
  return response.json();
}

export async function acquireSupervisorLock(state) {
  const lock = join(state, 'supervisor.lock');
  const nonce = randomUUID();
  await mkdir(state, { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await mkdir(lock);
      await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, nonce }), { flag: 'wx' });
      return async () => {
        const owner = await json(join(lock, 'owner.json'));
        if (owner?.nonce === nonce) await rm(lock, { recursive: true, force: true });
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = await json(join(lock, 'owner.json'));
      const age = Date.now() - (await lstat(lock)).mtimeMs;
      let stale = !owner && age > 60000;
      if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
        try { process.kill(owner.pid, 0); }
        catch (error) { if (error.code === 'ESRCH') stale = true; }
      }
      if (!stale) throw new Error('El supervisor ya está iniciado.');
      const abandoned = lock + '.stale-' + randomUUID();
      await rename(lock, abandoned);
      await rm(abandoned, { recursive: true, force: true });
    }
  }
  throw new Error('No se pudo adquirir el bloqueo del supervisor.');
}

function runHidden(executable, args, options = {}) {
  return spawn(executable, args, { ...options, shell: false, windowsHide: true });
}

async function command(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = runHidden(executable, args, { ...options, stdio: 'ignore', signal: AbortSignal.timeout(600000) });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Falló un proceso de preparación.')));
  });
}

function npmCli() {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    process.env.APPDATA && join(process.env.APPDATA, 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  const cli = candidates.find(path => path && path.endsWith('npm-cli.js') && existsSync(path));
  if (!cli) throw new Error('No se encontró npm-cli.js junto a Node.js.');
  return cli;
}

export async function installFromDirectory(source, configFile, root = defaultRoot(), state = defaultState(), configureWindows = true) {
  const manifest = await json(join(source, 'package.json'));
  if (manifest?.name !== 'rivastock-ai-bridge') throw new Error('Paquete inválido.');
  const destination = versionDirectory(root, manifest.version);
  if (existsSync(join(root, 'active.json'))) throw new Error('Ya existe una instalación administrada.');
  if (existsSync(join(state, 'supervisor.lock'))) {
    throw new Error('Hay un supervisor activo. Cerrá el Bridge anterior antes de migrar.');
  }
  await checkLegacyWorkerLock(state);
  const supplied = parseConfig(await readFile(configFile, 'utf8'));
  const savedPath = join(state, 'bridge.env');
  if (existsSync(savedPath)) {
    const saved = await readConfig(state);
    if (saved.AI_BRIDGE_WORKER_ID !== supplied.AI_BRIDGE_WORKER_ID) {
      throw new Error('La configuración existente pertenece a otro vínculo.');
    }
  }
  await mkdir(join(root, 'versions'), { recursive: true });
  await mkdir(join(root, 'launcher'), { recursive: true });
  await mkdir(state, { recursive: true });
  const stage = join(root, 'versions', '.install-' + randomUUID());
  let activated = false;
  try {
    await cp(source, stage, { recursive: true, errorOnExist: true, force: false,
      filter: path => path !== join(source, '.env') });
    await cp(join(stage, 'windows', 'bridge-launcher.mjs'), join(root, 'launcher', 'bridge-launcher.mjs'));
    await cp(join(stage, 'windows', 'update-core.mjs'), join(root, 'launcher', 'update-core.mjs'));
    await cp(join(stage, 'windows', 'legacy-lock.mjs'), join(root, 'launcher', 'legacy-lock.mjs'));
    await cp(join(stage, 'windows', 'configure-startup.ps1'), join(root, 'launcher', 'configure-startup.ps1'));
    const key = join(stage, 'windows', 'trusted-update-key.pem');
    if (existsSync(key)) await cp(key, join(root, 'launcher', 'trusted-update-key.pem'));
    const quote = value => '"' + value.replaceAll('"', '""') + '"';
    const commandLine = [process.execPath, join(root, 'launcher', 'bridge-launcher.mjs'), 'run'].map(quote).join(' ');
    const vbs = 'Option Explicit\r\nCreateObject("WScript.Shell").Run ' + quote(commandLine) + ', 0, False\r\n';
    // Windows Script Host reliably reads UTF-16 with a BOM, including user paths.
    await writeFile(join(root, 'launcher', 'start.vbs'), Buffer.from('\ufeff' + vbs, 'utf16le'));
    const uninstall = 'Option Explicit\r\nDim answer, purge, code, command, shell\r\n'
      + 'answer = MsgBox("¿Desinstalar RivaStock AI Bridge? Se conservarán las sesiones y la configuración.", 36, "RivaStock")\r\n'
      + 'If answer <> 6 Then WScript.Quit 0\r\n'
      + 'purge = MsgBox("¿Eliminar también todos los datos locales del Bridge, incluidas sus sesiones?", 35, "RivaStock")\r\n'
      + 'If purge = 2 Then WScript.Quit 0\r\n'
      + 'command = ' + quote([process.execPath, join(root, 'launcher', 'bridge-launcher.mjs'), 'uninstall', '--confirm-uninstall'].map(quote).join(' '))
      + '\r\nIf purge = 6 Then command = command & " --confirm-delete-state"\r\n'
      + 'Set shell = CreateObject("WScript.Shell")\r\ncode = shell.Run(command, 0, True)\r\n'
      + 'If code = 0 Then\r\n  MsgBox "Bridge desinstalado.", 64, "RivaStock"\r\nElse\r\n  MsgBox "No se pudo completar la desinstalación.", 16, "RivaStock"\r\nEnd If\r\n';
    await writeFile(join(root, 'launcher', 'uninstall.vbs'), Buffer.from('\ufeff' + uninstall, 'utf16le'));
    if (!existsSync(savedPath)) await cp(configFile, savedPath);
    await rm(join(state, 'control.json'), { force: true });
    await rename(stage, destination);
    await atomicJson(join(root, 'active.json'), { current: manifest.version, previous: null, pending: null });
    activated = true;
    await atomicJson(join(state, 'settings.json'), { profile: 'balanced', autoUpdate: false, paused: false });
    if (process.platform === 'win32' && configureWindows) {
      await command(join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
          join(root, 'launcher', 'configure-startup.ps1'), '-Mode', 'install', '-LauncherRoot', root]);
      const starter = runHidden(join(process.env.WINDIR, 'System32', 'wscript.exe'),
        ['//B', '//NoLogo', join(root, 'launcher', 'start.vbs')], { detached: true, stdio: 'ignore' });
      starter.on('error', () => {});
      starter.unref();
    }
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    if (activated) {
      await rm(join(root, 'active.json'), { force: true });
      await rm(destination, { recursive: true, force: true });
    }
    throw error;
  }
}

export async function findUpdate(root, config, current) {
  const url = config.AI_BRIDGE_UPDATE_MANIFEST_URL;
  const keyPath = join(root, 'launcher', 'trusted-update-key.pem');
  if (!url || !existsSync(keyPath)) throw new Error('Falta la clave pública o la dirección de actualizaciones.');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.pathname !== '/downloads/rivastock-ai-bridge-manifest.json'
    || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Dirección de actualización inválida.');
  const envelope = JSON.parse((await downloadBounded(url, 65536)).toString('utf8'));
  return verifyManifest(envelope, await readFile(keyPath), url, current);
}

export async function prepareUpdate(root, state, config, current, manifest) {
  manifest ??= await findUpdate(root, config, current);
  if (!manifest) return null;
  const destination = versionDirectory(root, manifest.version);
  if (existsSync(destination)) {
    const info = await lstat(destination);
    const marker = info.isDirectory() && !info.isSymbolicLink()
      ? await json(join(destination, '.rivastock-prepared.json')) : null;
    const pkg = marker ? await json(join(destination, 'package.json')) : null;
    if (marker?.sha256 === manifest.sha256 && pkg?.name === 'rivastock-ai-bridge'
      && pkg.version === manifest.version) return manifest.version;
    throw new Error('La versión ya existe y no coincide con la actualización.');
  }
  const bytes = await downloadBounded(manifest.packageUrl, manifest.bytes);
  verifyPackage(bytes, manifest);
  const stage = join(root, 'versions', '.update-' + randomUUID());
  try {
    await extractPackage(bytes, stage);
    const pkg = await json(join(stage, 'package.json'));
    if (pkg?.name !== 'rivastock-ai-bridge' || pkg.version !== manifest.version
      || !existsSync(join(stage, 'npm-shrinkwrap.json'))) throw new Error('Paquete incompatible.');
    await command(process.execPath, [npmCli(), 'ci', '--include=dev', '--no-audit', '--no-fund'], { cwd: stage });
    await command(process.execPath, ['--import', 'tsx', '-e', "import('./src/types.ts')"], { cwd: stage });
    await atomicJson(join(stage, '.rivastock-prepared.json'), { sha256: manifest.sha256 });
    await rename(stage, destination);
    return manifest.version;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

function startWorker(root, state, version, profile) {
  const cwd = versionDirectory(root, version);
  return runHidden(process.execPath, ['--env-file=' + join(state, 'bridge.env'), '--import', 'tsx', 'src/index.ts'], {
    cwd, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, CODEX_HOME: join(state, 'codex'), AI_BRIDGE_CODEX_HOME: join(state, 'codex'),
      AI_BRIDGE_WORKSPACE_DIR: join(state, 'workspace'), AI_BRIDGE_RESOURCE_PROFILE: profile },
  });
}

function waitForReady(child) {
  return new Promise(resolve => {
    const finish = result => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
      resolve(result);
    };
    const onMessage = msg => { if (msg?.type === 'bridge-ready') finish('ready'); };
    const onExit = code => finish(code === 75 ? 'offline' : 'failed');
    const onError = () => finish('failed');
    const timer = setTimeout(() => finish('timeout'), 120000);
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

export function waitForStableWorker(child, graceMs = 10000) {
  return new Promise(resolve => {
    const finish = result => {
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(result);
    };
    const onExit = code => finish(code === 75 ? 'offline' : 'failed');
    const timer = setTimeout(() => finish('ready'), graceMs);
    child.once('exit', onExit);
    if (child.exitCode !== null || child.signalCode !== null) onExit(child.exitCode);
  });
}

async function drain(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
    if (child.connected) child.send({ type: 'bridge-quiesce' }, error => { if (error) reject(error); });
    else reject(new Error('El worker perdió su canal de control.'));
  });
}

export async function runSupervisor(root = defaultRoot(), state = defaultState()) {
  const release = await acquireSupervisorLock(state);
  const logDir = join(state, 'logs');
  await mkdir(logDir, { recursive: true });
  const logPath = join(logDir, 'supervisor.log');
  const events = [];
  const log = message => {
    const at = new Date().toISOString();
    const code = message.startsWith('Actualización confirmada') ? 'update_installed'
      : message.includes('restauró') || message.includes('recuperó') ? 'rollback'
      : message.includes('conectado') ? 'connected'
      : message.includes('vínculo') ? 'authorization'
      : message.includes('conectividad') ? 'offline' : 'attention';
    events.unshift({ code, at });
    events.splice(20);
    return appendFile(logPath, at + ' ' + message + '\n').catch(() => {});
  };
  let logWrites = Promise.resolve();
  const writeWorkerLog = chunk => {
    logWrites = logWrites.then(async () => {
      const info = await stat(logPath).catch(() => null);
      if (info && info.size + chunk.length > 5 * 1024 * 1024) {
        await rm(logPath + '.1', { force: true });
        await rename(logPath, logPath + '.1');
      }
      await appendFile(logPath, chunk);
    }).catch(() => {});
  };
  let child = null, stopping = false, paused = false, nextCheck = Date.now() + jitter(30000);
  let retry = 1000, lastCommand = (await json(join(state, 'processed-control.json')))?.id ?? null;
  let prepared = null, lastRemoteAt = 0, metrics = {}, runtimeState = 'reconnecting', queuedManual = null;
  const launch = (version, profile) => {
    const worker = startWorker(root, state, version, profile);
    worker.stdout.on('data', writeWorkerLog);
    worker.stderr.on('data', writeWorkerLog);
    worker.on('message', message => {
      if (message?.type === 'bridge-metrics') metrics = {
        cpuPercent: message.cpuPercent, memoryBytes: message.memoryBytes, uptimeSeconds: message.uptimeSeconds,
      };
    });
    return worker;
  };
  const stop = () => { stopping = true; if (child?.connected) child.send({ type: 'bridge-quiesce' }, () => {}); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    let active = await json(join(root, 'active.json'));
    if (!active) throw new Error('No hay instalación activa.');
    if (active.pending) {
      active = { current: active.pending.previous, previous: null, pending: null };
      await atomicJson(join(root, 'active.json'), active);
      await log('Se recuperó la versión anterior tras una activación incompleta.');
    }
    const config = await readConfig(state);
    const pollRemote = async () => {
      if (Date.now() - lastRemoteAt < 60000) return;
      lastRemoteAt = Date.now();
      try {
        const disk = await statfs(state).catch(() => null);
        const available = await json(join(state, 'available.json'));
        const history = await json(join(state, 'update-history.json'), []);
        const settings = await json(join(state, 'settings.json'), {});
        const report = { state: runtimeState, version: active.current, launcherVersion: LAUNCHER_VERSION,
          availableVersion: available?.version ?? null, history, events, ...metrics,
          deferredUntil: settings.deferredUntil ?? null,
          freeBytes: disk ? Number(disk.bavail) * Number(disk.bsize) : null,
          signedUpdates: existsSync(join(root, 'launcher', 'trusted-update-key.pem'))
            && Boolean(config.AI_BRIDGE_UPDATE_MANIFEST_URL) };
        const response = await syncControl(config, report, lastCommand);
        if (response.command && response.command.id !== lastCommand) {
          await atomicJson(join(state, 'control.json'), response.command);
        }
      } catch { await log('No se pudo sincronizar el panel de control.'); }
    };
    const processed = async id => {
      lastCommand = id;
      await atomicJson(join(state, 'processed-control.json'), { id });
      lastRemoteAt = 0;
    };
    while (!stopping) {
  let settings = await json(join(state, 'settings.json'), { profile: 'balanced', autoUpdate: false, paused: false });
  settings = { ...settings, autoUpdate: settings.autoUpdate === true };
      runtimeState = settings.paused ? 'paused' : 'reconnecting';
      await pollRemote();
      const initialControl = await json(join(state, 'control.json'));
      if (initialControl?.id !== lastCommand && initialControl?.action === 'stop') break;
      if (initialControl && initialControl.id !== lastCommand) {
        if (initialControl.action === 'resume' || initialControl.action === 'restart') settings.paused = false;
        else if (initialControl.action === 'pause') settings.paused = true;
        else if (initialControl.action === 'profile' && PROFILES.includes(initialControl.value)) settings.profile = initialControl.value;
        else if (initialControl.action === 'auto' && typeof initialControl.value === 'boolean') settings.autoUpdate = initialControl.value;
        else if (initialControl.action === 'defer') settings.deferredUntil = new Date(Date.now() + 86400000).toISOString();
        else if (initialControl.action === 'check' || initialControl.action === 'update') {
          queuedManual = initialControl.action;
          nextCheck = 0;
          if (settings.paused) { settings.paused = false; }
        }
        await atomicJson(join(state, 'settings.json'), settings);
        await processed(initialControl.id);
      }
      paused = settings.paused === true;
      if (paused) { runtimeState = 'paused'; await pollRemote(); await delay(5000); continue; }
      child = launch(active.current,
        PROFILES.includes(settings.profile) ? settings.profile : 'balanced');
      const ready = await waitForReady(child);
      if (ready === 'failed' && child.exitCode !== null) {
        await log('El worker no pudo iniciar.');
      }
      if (ready !== 'ready') {
        // A slow or disconnected worker is never killed by a timeout.
        if (child.exitCode === null) await drain(child);
        if (child.exitCode === 78) { await log('El vínculo requiere atención.'); break; }
        await delay(jitter(retry)); retry = Math.min(retry * 2, 60000); continue;
      }
      retry = 1000;
      runtimeState = 'connected';
      lastRemoteAt = 0;
      await pollRemote();
      await atomicJson(join(state, 'status.json'), { version: active.current, launcherVersion: LAUNCHER_VERSION,
        state: 'connected', since: new Date().toISOString() });
      await log('Worker conectado.');
      let requestRestart = false;
      while (!stopping && child.exitCode === null && child.signalCode === null && !requestRestart) {
        await pollRemote();
        const control = await json(join(state, 'control.json'));
        let manual = queuedManual;
        if (control && control.id !== lastCommand) {
          await processed(control.id);
          if (control.action === 'stop') {
            stopping = true;
            requestRestart = true;
          } else if (control.action === 'pause') {
            settings = { ...settings, paused: true };
            await atomicJson(join(state, 'settings.json'), settings);
            requestRestart = true;
          } else if (control.action === 'restart') requestRestart = true;
          else if (control.action === 'diagnose') { lastRemoteAt = 0; }
          else if (control.action === 'defer') {
            settings = { ...settings, deferredUntil: new Date(Date.now() + 86400000).toISOString() };
            await atomicJson(join(state, 'settings.json'), settings);
          }
          else if (control.action === 'check' || control.action === 'update') {
            manual = queuedManual = control.action;
            nextCheck = 0;
          }
          else if (control.action === 'profile' && PROFILES.includes(control.value)) {
            settings = { ...settings, profile: control.value };
            await atomicJson(join(state, 'settings.json'), settings);
            requestRestart = true;
          } else if (control.action === 'auto' && typeof control.value === 'boolean') {
            settings = { ...settings, autoUpdate: control.value };
            await atomicJson(join(state, 'settings.json'), settings);
          }
        }
        if (!requestRestart && Date.now() >= nextCheck && config.AI_BRIDGE_UPDATE_MANIFEST_URL
          && existsSync(join(root, 'launcher', 'trusted-update-key.pem'))) {
          nextCheck = Date.now() + jitter(CHECK_INTERVAL);
          try {
            const manifest = await findUpdate(root, config, active.current);
            await atomicJson(join(state, 'available.json'), { version: manifest?.version ?? null,
              checkedAt: new Date().toISOString() });
            const failed = await json(join(state, 'failed-update.json'));
            if (shouldInstallUpdate(settings, manual, manifest, failed?.version)) {
              prepared = await prepareUpdate(root, state, config, active.current, manifest);
              const reservation = await action(config, 'worker_update_prepare');
              if (reservation.data?.ready === true) {
                queuedManual = null;
                runtimeState = 'updating';
                lastRemoteAt = 0;
                await pollRemote();
                await drain(child);
                const previous = active.current;
                active = { current: prepared, previous, pending: { previous } };
                await atomicJson(join(root, 'active.json'), active);
                child = launch(prepared,
                  PROFILES.includes(settings.profile) ? settings.profile : 'balanced');
                let result = await waitForReady(child);
                if (result === 'ready') result = await waitForStableWorker(child);
                if (result === 'ready') {
                  runtimeState = 'connected';
                  lastRemoteAt = 0;
                  active.pending = null;
                  await atomicJson(join(root, 'active.json'), active);
                  await log('Actualización confirmada: ' + prepared);
                  await recordUpdate(state, prepared, 'installed');
                } else if (result === 'offline') {
                  await log('Activación pendiente de conectividad.');
                  // Keep the candidate pending; restart will recover the previous version.
                  requestRestart = true;
                } else {
                  if (child.exitCode === null) await drain(child);
                  active = { current: previous, previous: null, pending: null };
                  await atomicJson(join(root, 'active.json'), active);
                  await atomicJson(join(state, 'failed-update.json'), { version: prepared });
                  await log('Se restauró la versión anterior.');
                  await recordUpdate(state, prepared, 'rolled_back');
                  requestRestart = true;
                }
                prepared = null;
              } else {
                queuedManual = manual === 'update' ? 'update' : null;
                nextCheck = Date.now() + 15000;
              }
            } else {
              queuedManual = null;
            }
          } catch {
            queuedManual = null;
            await log(safeError());
          }
        }
        if (!requestRestart) await delay(5000);
      }
      if (child?.exitCode === null) await drain(child);
      if (active.pending) {
        active = { current: active.pending.previous, previous: null, pending: null };
        await atomicJson(join(root, 'active.json'), active);
      }
      if (child?.exitCode === 78) { await log('El vínculo requiere atención.'); break; }
      if (!stopping) await delay(jitter(retry));
      retry = Math.min(retry * 2, 60000);
    }
    await atomicJson(join(state, 'status.json'), { state: 'stopped', version: active.current });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (child?.exitCode === null) await drain(child).catch(() => {});
    await logWrites;
    await release();
  }
}

export async function sendControl(action, value, state = defaultState()) {
  if (!['pause', 'resume', 'restart', 'check', 'update', 'defer', 'profile', 'auto', 'stop', 'diagnose'].includes(action)
    || (action === 'profile' && !PROFILES.includes(value))
    || (action === 'auto' && typeof value !== 'boolean')) throw new Error('Control inválido.');
  if (action === 'resume') {
    const settings = await json(join(state, 'settings.json'), { profile: 'balanced', autoUpdate: false });
    await atomicJson(join(state, 'settings.json'), { ...settings, paused: false });
    return;
  }
  await atomicJson(join(state, 'control.json'), { id: randomUUID(), action, value });
}

export async function uninstall(confirm, purge = false, root = defaultRoot(), state = defaultState(), configureWindows = true) {
  if (confirm !== '--confirm-uninstall') throw new Error('Se requiere confirmación explícita.');
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink() || !await json(join(root, 'active.json'))) {
    throw new Error('La instalación no es válida.');
  }
  if (existsSync(join(state, 'supervisor.lock'))) {
    await sendControl('stop', undefined, state);
    const deadline = Date.now() + 15 * 60 * 1000;
    while (existsSync(join(state, 'supervisor.lock')) && Date.now() < deadline) await delay(1000);
    if (existsSync(join(state, 'supervisor.lock'))) throw new Error('El Bridge sigue trabajando.');
  }
  if (process.platform === 'win32' && configureWindows) {
    await command(join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        join(root, 'launcher', 'configure-startup.ps1'), '-Mode', 'remove', '-LauncherRoot', root]);
  }
  process.chdir(homedir());
  // Remove only version directories with the Bridge package identity.
  const { readdir } = await import('node:fs/promises');
  for (const version of await readdir(join(root, 'versions'))) {
    try { compareVersions(version, version); } catch { continue; }
    const dir = versionDirectory(root, version);
    const stat = await lstat(dir);
    const pkg = stat.isDirectory() && !stat.isSymbolicLink() ? await json(join(dir, 'package.json')) : null;
    if (pkg?.name === 'rivastock-ai-bridge' && pkg.version === version) await rm(dir, { recursive: true, force: true });
  }
  for (const name of ['start.vbs', 'uninstall.vbs', 'bridge-launcher.mjs', 'update-core.mjs', 'legacy-lock.mjs',
    'configure-startup.ps1', 'trusted-update-key.pem']) {
    await rm(join(root, 'launcher', name), { force: true });
  }
  await rm(join(root, 'active.json'), { force: true });
  for (const dir of [join(root, 'versions'), join(root, 'launcher'), root]) await rmdir(dir).catch(() => {});
  if (purge) await rm(state, { recursive: true, force: true });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode = 'run', value, flag] = process.argv.slice(2);
  try {
    if (mode === 'run') await runSupervisor();
    else if (mode === 'install') await installFromDirectory(resolve(here, '..'), resolve(value));
    else if (mode === 'uninstall') await uninstall(value, flag === '--confirm-delete-state');
    else if (mode === 'status') console.log(JSON.stringify(await json(join(defaultState(), 'status.json')), null, 2));
    else await sendControl(mode, mode === 'auto' ? value === 'true' : value);
  } catch (error) {
    process.stderr.write((error instanceof LegacyLockError ? error.message : safeError()) + '\n');
    process.exitCode = 1;
  }
}
