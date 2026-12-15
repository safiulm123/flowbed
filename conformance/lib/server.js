// Starts one implementation on a private test port with its own throw-away database.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const IMPLS = ['python', 'php', 'nextjs'];
export const BUGS = JSON.parse(readFileSync(path.join(ROOT, 'spec/bugs.json')));
const TOKEN = 'flowbed-truth';
const PORT = { python: 4203, php: 4201, nextjs: 4202 };

const COMMAND = {
  python: (port) => [path.join(ROOT, 'python/.venv/bin/python'), ['app.py'], 'python'],
  php: (port) => ['php', ['-S', `127.0.0.1:${port}`, '-t', 'public', 'public/index.php'], 'php'],
  nextjs: (port) => [process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port)], 'nextjs'],
};

export async function start(impl, bugs = '') {
  const port = PORT[impl];
  const dir = mkdtempSync(path.join(tmpdir(), 'flowbed-'));
  const [cmd, args, cwd] = COMMAND[impl](port);
  const env = { ...process.env, PORT: String(port), FLOWBED_BUGS: bugs, FLOWBED_DB: path.join(dir, 'db.sqlite'),
    FLOWBED_NOW: '2026-01-15', FLOWBED_TRUTH_TOKEN: TOKEN };
  const child = spawn(cmd, args, { cwd: path.join(ROOT, cwd), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const server = {
    impl, base,
    log: () => log,
    async truth() {
      const res = await fetch(`${base}/__truth/state?token=${TOKEN}`, { headers: { Connection: 'close' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`truth dump ${res.status}\n${log}`);
      return res.text();
    },
    async reset() {
      const res = await fetch(`${base}/__reset`, { method: 'POST', headers: { Connection: 'close' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`reset ${res.status}\n${log}`);
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise((done) => child.once('exit', done));
      child.kill();
      const force = setTimeout(() => child.kill('SIGKILL'), 5000);
      await gone;
      clearTimeout(force);
      rmSync(dir, { recursive: true, force: true });
    },
  };
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${base}/login`, { headers: { Connection: 'close' }, signal: AbortSignal.timeout(2000) });
      if (res.ok) return server;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error(`${impl} did not start on ${port}\n${log}`);
}
