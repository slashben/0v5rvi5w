// The demo's own world: a temporary home, a service on a spare port and a private tmux server with the
// stand-in sessions. Nothing outside the temporary folder is read as configuration or written.
import { execFile, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SESSIONS } from './lib.mjs';

const exec = promisify(execFile);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * The home folder the sessions report. It does not exist: the stand-ins really run under the temporary home,
 * and a real path there would put a temporary folder name on screen.
 */
export const SHOWN_HOME = '/home/dev';

/** The board state each start state of the scenario must show before the recording begins. */
export const START_STATE = { idle: 'idle', working: 'working', blocked: 'blocked', finished: 'done-unseen' };

const portFree = port => new Promise(resolve => {
  const s = createServer();
  s.once('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});

/** The sessions as the page receives them: the first message of the service's event stream. */
export async function board(url) {
  const ctl = new AbortController();
  try {
    const res = await fetch(`${url}/api/events`, { signal: ctl.signal });
    let text = '';
    for await (const chunk of res.body) {
      text += Buffer.from(chunk).toString('utf8');
      const m = /^data: (.*)\n\n/m.exec(text);
      if (m) return JSON.parse(m[1]);
    }
    throw new Error('demo: the event stream ended without sessions');
  } finally { ctl.abort(); }
}

async function waitFor(what, fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* not there yet */ }
    if (Date.now() > end) throw new Error(`demo: timed out waiting for ${what}`);
    await sleep(150);
  }
}

/**
 * Starts the service and the stand-in sessions. `scripts` is where standin.mjs lives. `onStop` receives the
 * function that removes everything as soon as there is something to remove, so that a caller can stop a
 * demo that is still starting. `failAfter` and `onRoot` exist for the tests.
 */
export async function startDemo({ repoRoot, port = 4787, log = () => {}, scripts = join(repoRoot, 'scripts', 'demo'), failAfter, onRoot, onStop } = {}) {
  const cli = join(repoRoot, 'packages', 'service', 'dist', 'cli.js');
  if (!existsSync(cli)) throw new Error('demo: packages/service/dist/cli.js is missing, run npm run build first');
  if (!(await portFree(port))) throw new Error(`demo: port ${port} is in use`);

  const root = mkdtempSync(join(tmpdir(), 'ovw-demo-'));
  onRoot?.(root);
  const home = join(root, 'home');
  const configDir = join(home, '.claude');
  const hooks = join(root, 'hooks');
  const url = `http://127.0.0.1:${port}`;
  // Only what the service and tmux need: no desktop session, no TMUX, no path recorded by a real install.
  const env = {
    PATH: process.env.PATH, LANG: process.env.LANG ?? 'C.UTF-8', TERM: 'xterm-256color',
    HOME: home, XDG_CONFIG_HOME: join(root, 'config'), XDG_STATE_HOME: join(root, 'state'),
    TMUX_TMPDIR: join(root, 'tmux'), OVERVIEW_CLAUDE: join(root, 'bin', 'claude'),
  };
  let service;
  let stopped = false;
  // One tmux command at a time, remembered, so that stop can wait for the one in flight: a session created
  // after the server was killed would start a new server.
  let inFlight = Promise.resolve();
  const tmux = (...args) => { inFlight = exec('tmux', args, { env }); return inFlight; };
  // In its own process group: a Ctrl-C in the terminal goes to every process of ours, and must not stop this one.
  const killTmux = () => new Promise(resolve => {
    const child = spawn('tmux', ['kill-server'], { env, detached: true, stdio: 'ignore' });
    child.on('close', resolve);
    child.on('error', resolve);
  });

  async function stop() {
    if (stopped) return;
    stopped = true;
    await inFlight.catch(() => {});
    await killTmux();
    if (service && service.exitCode === null) {
      const gone = new Promise(r => service.once('exit', r));
      service.kill('SIGTERM');
      await Promise.race([gone, sleep(3000).then(() => service.kill('SIGKILL'))]);
    }
    rmSync(root, { recursive: true, force: true });
  }

  onStop?.(stop);
  log(`demo folder ${root}`);
  try {
    for (const d of [configDir, hooks, join(root, 'config', '0v5rvi5w'), join(root, 'state'), join(root, 'tmux'), join(root, 'bin')]) mkdirSync(d, { recursive: true });
    for (const s of SESSIONS) mkdirSync(join(home, s.folder), { recursive: true });
    writeFileSync(join(root, 'config', '0v5rvi5w', 'config.json'), JSON.stringify({ port, configDirs: ['~/.claude'] }));
    writeFileSync(env.OVERVIEW_CLAUDE, '#!/bin/sh\nexit 0\n');
    chmodSync(env.OVERVIEW_CLAUDE, 0o755);
    for (const f of ['hook.sh', 'ask.sh']) {
      writeFileSync(join(hooks, f), readFileSync(join(repoRoot, 'packages', 'service', 'assets', f), 'utf8').replaceAll('__PORT__', String(port)));
    }

    const out = openSync(join(root, 'service.log'), 'a');
    service = spawn(process.execPath, [cli, 'serve'], { env, cwd: home, stdio: ['ignore', out, out] });
    await waitFor('the service', async () => (await fetch(`${url}/api/health`)).ok, 10000);
    log(`service on ${url}`);
    if (failAfter === 'service') throw new Error('demo: stopped after service');

    for (const s of SESSIONS) {
      if (stopped) throw new Error('demo: stopped while starting');
      await tmux('new-session', '-d', '-s', s.key, '-x', '120', '-y', '30', '-c', join(home, s.folder),
        'env', `DEMO_HOOKS=${hooks}`, `DEMO_CONFIG_DIR=${configDir}`, `DEMO_CWD=${join(SHOWN_HOME, s.folder)}`, process.execPath, join(scripts, 'standin.mjs'), s.key);
    }
    if (failAfter === 'sessions') throw new Error('demo: stopped after sessions');
    // A session that starts idle has finished a turn that was already looked at.
    const idle = SESSIONS.filter(s => s.start === 'idle').map(s => s.name);
    await waitFor('the sessions to reach their start states', async () => {
      const views = await board(url);
      for (const v of views) {
        if (idle.includes(v.name) && v.state === 'done-unseen') await fetch(`${url}/api/sessions/${encodeURIComponent(v.key)}/seen`, { method: 'POST' });
      }
      // The service looks at tmux every two seconds; a session can be typed into once it has seen its pane.
      return SESSIONS.every(s => {
        const v = views.find(x => x.name === s.name);
        return v?.state === START_STATE[s.start] && v.control === 'tmux';
      });
    }, 20000);
    log(`${SESSIONS.length} sessions ready`);
    if (stopped) throw new Error('demo: stopped while starting');
    return { url, root, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}
