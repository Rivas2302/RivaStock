import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codexCommand, codexEnvironment, readCodexUsage } from './codex-usage.mjs';

const versionDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(versionDir, '..', '..');
const state = join(homedir(), '.rivastock-ai-bridge');
const home = join(state, 'codex');
const exists = path => access(path).then(() => true, () => false);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
function run(command, args, options) {
  return new Promise((ok, fail) => {
    const child = spawn(command, args, { shell: false, stdio: 'inherit', ...options });
    child.once('error', fail);
    child.once('exit', code => code === 0 ? ok() : fail(new Error('La operacion no se completo.')));
  });
}
async function question(prompt) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await input.question(prompt)).trim(); } finally { input.close(); }
}
async function main() {
  if (process.platform !== 'win32') throw new Error('Este asistente requiere Windows.');
  const active = await json(join(root, 'active.json'));
  const pkg = await json(join(versionDir, 'package.json'));
  if (active.current !== pkg.version || active.pending) throw new Error('La version no esta activa. Abri la version actual del Bridge.');
  const account = await readCodexUsage({ home });
  console.log('Cuenta:', account.email || (account.state === 'signed_out' ? 'Sin sesion' : 'No informada'));
  console.log('Plan:', account.plan || 'No informado');
  if (await question('\n1. Cambiar cuenta\n2. Salir\nOpcion: ') !== '1') return;
  console.log('Se esperara a que terminen las tareas activas antes de cerrar sesion.');
  if ((await question('Escribi SI para continuar: ')).toUpperCase() !== 'SI') return;
  const command = codexCommand();
  const launcher = await import(pathToFileURL(join(root, 'launcher', 'bridge-launcher.mjs')).href);
  const lock = join(state, 'supervisor.lock');
  if (await exists(lock)) {
    await launcher.sendControl('stop', undefined, state);
    const deadline = Date.now() + 15 * 60_000;
    while (await exists(lock) && Date.now() < deadline) await delay(1000);
    if (await exists(lock)) throw new Error('El Bridge sigue trabajando. No se cambio la cuenta.');
  }
  try {
    const env = codexEnvironment(home);
    await run(command, ['logout'], { env });
    console.log('Inicia sesion en el navegador con la cuenta deseada.');
    await run(command, ['login'], { env });
    const next = await readCodexUsage({ home });
    console.log('Cuenta:', next.email || 'No informada', '| Plan:', next.plan || 'No informado');
  } finally {
    console.log('Reiniciando el Bridge.');
    const wscript = join(process.env.WINDIR || 'C:\\Windows', 'System32', 'wscript.exe');
    const child = spawn(wscript, ['//B', '//NoLogo', join(root, 'launcher', 'start.vbs')],
      { detached: true, windowsHide: true, stdio: 'ignore', shell: false });
    child.on('error', () => console.error('No se pudo reiniciar. Abri RivaStock AI Bridge desde Inicio.'));
    child.unref();
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'No se pudo cambiar la cuenta.'); process.exitCode = 1; });
