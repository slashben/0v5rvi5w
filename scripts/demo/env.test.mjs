import { expect, test } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SESSIONS } from './lib.mjs';
import { board, startDemo, START_STATE } from './env.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const has = cmd => { try { execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }); return true; } catch { return false; } };
// Like the real-tmux tests of the service: skipped where tmux, curl or the built service is missing.
const real = has('tmux') && has('curl') && process.platform === 'linux' && existsSync(join(repoRoot, 'packages/service/dist/cli.js'));

const listen = () => new Promise(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => resolve(s)); });
const freePort = async () => { const s = await listen(); const { port } = s.address(); await new Promise(r => s.close(r)); return port; };
const portFree = port => new Promise(resolve => {
  const s = createServer();
  s.once('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});
// Processes that still name the demo's folder: its tmux server and the service's children.
const leftovers = root => { try { return execFileSync('pgrep', ['-f', root], { encoding: 'utf8' }).trim(); } catch { return ''; } };
const until = async (fn, ms) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return undefined; await new Promise(r => setTimeout(r, 150)); }
};

// The build is checked before the port, so without a build this would get the other message.
test.skipIf(!existsSync(join(repoRoot, 'packages/service/dist/cli.js')))('refuses a busy port', async () => {
  const s = await listen();
  const { port } = s.address();
  await expect(startDemo({ repoRoot, port })).rejects.toThrow(`demo: port ${port} is in use`);
  await new Promise(r => s.close(r));
});

test('says when the build is missing', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'demo-empty-'));
  await expect(startDemo({ repoRoot: empty, port: await freePort(), scripts: join(repoRoot, 'scripts/demo') }))
    .rejects.toThrow('demo: packages/service/dist/cli.js is missing, run npm run build first');
});

test.skipIf(!real)('starts five sessions in their start states, takes a prompt, and removes everything on stop', async () => {
  const port = await freePort();
  const demo = await startDemo({ repoRoot, port });
  try {
    const views = await board(demo.url);
    expect(views.map(v => v.name).sort()).toEqual(SESSIONS.map(s => s.name).sort());
    for (const s of SESSIONS) expect([s.name, views.find(v => v.name === s.name).state]).toEqual([s.name, START_STATE[s.start]]);
    for (const v of views) { expect(v.cwd.startsWith('/home/dev/demo/')).toBe(true); expect(v.control).toBe('tmux'); }

    const target = views.find(v => v.name === 'checkout-discounts');
    const r = await fetch(`${demo.url}/api/sessions/${encodeURIComponent(target.key)}/prompt`, {
      method: 'POST',
      headers: { origin: demo.url, 'x-0v5rvi5w': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Add a discount field to the cart' }),
    });
    expect(await r.json()).toEqual({ ok: true });
    const working = await until(async () => (await board(demo.url)).find(v => v.key === target.key).state === 'working', 5000);
    expect(working).toBe(true);
    const t = await (await fetch(`${demo.url}/api/sessions/${encodeURIComponent(target.key)}/transcript`)).json();
    expect(t.items.some(i => i.kind === 'user' && i.text === 'Add a discount field to the cart')).toBe(true);
  } finally {
    await demo.stop();
  }
  expect(existsSync(demo.root)).toBe(false);
  expect(await portFree(port)).toBe(true);
  expect(await until(() => leftovers(demo.root) === '', 3000)).toBe(true);
}, 40000);

test.skipIf(!real)('a failure after the sessions started removes the tmux server too', async () => {
  const port = await freePort();
  let root;
  await expect(startDemo({ repoRoot, port, failAfter: 'sessions', onRoot: r => { root = r; } })).rejects.toThrow('demo: stopped after sessions');
  expect(existsSync(root)).toBe(false);
  expect(await portFree(port)).toBe(true);
  expect(await until(() => leftovers(root) === '', 3000)).toBe(true);
}, 20000);

test.skipIf(!real)('Ctrl-C while the demo is still starting removes everything', async () => {
  const port = await freePort();
  const child = spawn(process.execPath, [join(repoRoot, 'scripts/demo/run.mjs'), '--serve', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  // The service is up and the sessions are being started: the moment between the two log lines.
  expect(await until(() => /service on/.test(out), 15000)).toBe(true);
  const root = /demo folder (\S+)/.exec(out)[1];
  child.kill('SIGINT');
  await new Promise(r => child.once('exit', r));
  expect(existsSync(root)).toBe(false);
  expect(await portFree(port)).toBe(true);
  expect(await until(() => leftovers(root) === '', 3000)).toBe(true);
}, 30000);

test.skipIf(!real)('a failure during start still removes everything', async () => {
  const port = await freePort();
  let root;
  await expect(startDemo({ repoRoot, port, failAfter: 'service', onRoot: r => { root = r; } })).rejects.toThrow('demo: stopped after service');
  expect(root).toBeTruthy();
  expect(existsSync(root)).toBe(false);
  expect(await portFree(port)).toBe(true);
}, 20000);
