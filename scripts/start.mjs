import { execFile, spawn } from 'node:child_process';
import { access, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exists = path => access(path).then(() => true, () => false);
const venvPython = venv => join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

export function startArgs(argv) {
  const { values } = parseArgs({ args: argv, options: {
    project: { type: 'string' }, input: { type: 'string' }, port: { type: 'string' },
  }});
  if (Boolean(values.project) === Boolean(values.input)) throw new Error('informe project ou input, exclusivamente');
  const args = values.project ? ['montar', '--project', resolve(values.project)] : ['limpar', '--input', resolve(values.input)];
  if (values.port !== undefined) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('porta inválida: use um inteiro entre 1 e 65535');
    args.push('--port', String(port));
  }
  return args;
}

export function sidecarSynced(dir) {
  return new Promise(resolvePromise => {
    execFile('uv', ['sync', '--locked', '--check', '--offline'], { cwd: dir }, error => resolvePromise(!error));
  });
}

export async function main(root = ROOT, argv = process.argv.slice(2), { sidecarReady = sidecarSynced } = {}) {
  const python = venvPython(join(root, 'work/engine-venv'));
  if (!(await exists(python))) {
    throw new Error(`Python do motor não encontrado em ${python}\nExecute primeiro: node scripts/setup.mjs`);
  }
  if (!(await exists(join(root, 'node_modules')))) {
    throw new Error(`Dependências do pacote JS não encontradas em ${join(root, 'node_modules')}\nExecute primeiro: node scripts/setup.mjs`);
  }
  for (const [sidecar, name] of [['speech', 'fala'], ['vision', 'visão']]) {
    const dir = join(root, 'services', sidecar);
    if (!(await sidecarReady(dir))) {
      throw new Error(`Ambiente Python de ${name} ausente ou incompleto em ${join(dir, '.venv')}\nExecute primeiro: node scripts/setup.mjs`);
    }
  }
  const child = spawn(process.execPath, [
    '--experimental-strip-types', join(root, 'apps/cli/src/index.ts'), ...startArgs(argv),
  ], {
    cwd: root, stdio: 'inherit', env: { ...process.env, DECUPA_ENGINE_PYTHON: python },
  });
  child.once('error', error => { console.error(`falha ao iniciar o Decupa: ${error.message}`); process.exitCode = 1; });
  child.once('exit', code => { process.exitCode = code ?? 1; });
  const alive = () => child.exitCode === null && child.signalCode === null;
  process.on('SIGINT', () => {});
  const forwarded = process.platform === 'win32' ? ['SIGTERM'] : ['SIGTERM', 'SIGHUP'];
  for (const signal of forwarded) process.on(signal, () => { if (alive()) child.kill(signal); });
  process.on('exit', () => { if (alive()) child.kill('SIGTERM'); });
  return child;
}

const invokedAs = process.argv[1]
  ? await realpath(resolve(process.argv[1])).catch(() => resolve(process.argv[1]))
  : undefined;
if (invokedAs && invokedAs === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
