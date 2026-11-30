#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { install, uninstall } from './install/install.js';
import { ExtHub, focusSeenDue } from './exthub.js';
import { applyHook, createServer } from './http.js';
import { makeJump } from './jump.js';
import { ancestors, comm } from './proctree.js';
import { WindowCallsRaiser } from './raiser.js';
import { scanRegistry } from './registry.js';
import { SeenFile } from './seen.js';
import { drainSpoolIfPending } from './spool.js';
import { Store } from './store.js';
import { findOnPath, planWrap, shouldWrap } from './wrap.js';

function serve(): void {
  const config = loadConfig();
  mkdirSync(config.stateDir, { recursive: true });
  const store = new Store({
    scan: () => scanRegistry(config.configDirs),
    seen: new SeenFile(join(config.stateDir, 'seen.json')),
    now: Date.now,
  });
  store.refresh();
  const drainSpool = (): void => {
    drainSpoolIfPending(join(config.stateDir, 'spool.jsonl'), (p, at) => applyHook({ store, config }, p, at));
  };
  drainSpool();

  const hub = new ExtHub();
  const markFocusedSeen = (): void => {
    const f = hub.focusedPidSince();
    if (!f) return;
    const now = Date.now();
    for (const v of store.views()) {
      if (v.state !== 'done-unseen') continue;
      const pid = Number(v.key);
      if (!Number.isInteger(pid) || ![pid, ...ancestors(pid)].includes(f.pid)) continue;
      if (focusSeenDue(f.since, v.stateSince, now)) store.markSeen(v.key);
    }
  };

  setInterval(() => {
    try { store.refresh(); drainSpool(); markFocusedSeen(); } catch (err) { console.error('refresh failed:', err); }
  }, 1000);

  const staticDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  const server = createServer({
    store, config, staticDir,
    jump: makeJump({ store, hub, raiser: new WindowCallsRaiser(), ancestors, comm }),
    onUpgrade: (req, socket, head) => hub.handleUpgrade(req, socket, head),
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(err.code === 'EADDRINUSE'
      ? `0v5rvi5w: port ${config.port} is already in use (is another instance running?)`
      : `0v5rvi5w: server error: ${err.message}`);
    process.exit(1);
  });
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`0v5rvi5w listening on http://127.0.0.1:${config.port}`);
  });
}

async function manage(fn: typeof install): Promise<void> {
  try {
    await fn(loadConfig(), { dryRun: process.argv.includes('--dry-run'), onAction: line => console.log(line) });
  } catch (err) {
    console.error(`0v5rvi5w: ${(err as Error).message}`);
    process.exit(1);
  }
}

function wrapClaude(): void {
  const args = process.argv.slice(3);
  const tty = { stdinTTY: !!process.stdin.isTTY, stdoutTTY: !!process.stdout.isTTY };
  const tmuxPath = findOnPath('tmux');
  if (!tmuxPath && !process.env.TMUX && shouldWrap(args, tty)) console.error('0v5rvi5w: tmux not found, running claude directly');
  const plan = planWrap(args, process.env, process.cwd(), tmuxPath, process.pid, tty);
  if (plan.setup) {
    const setup = spawnSync(plan.setup.cmd, plan.setup.args, { stdio: 'inherit' });
    if (setup.status !== 0) {
      console.error('0v5rvi5w: could not start the tmux session');
      process.exit(setup.status ?? 1);
    }
  }
  const { run } = plan;
  const child = spawn(run.cmd, run.args, { stdio: 'inherit' });
  child.on('error', err => { console.error(`0v5rvi5w: cannot run ${run.cmd}: ${err.message}`); process.exit(127); });
  child.on('exit', (code, signal) => {
    // claude may have exited before we attached: then the session is gone and that is a normal finish
    if (plan.setup && code !== 0 && spawnSync(run.cmd, ['has-session', '-t', run.args[run.args.length - 1]]).status !== 0) process.exit(0);
    process.exit(code ?? (signal ? 128 : 1));
  });
}

const cmd = process.argv[2];
if (cmd === 'serve') serve();
else if (cmd === 'claude') wrapClaude();
else if (cmd === 'install') await manage(install);
else if (cmd === 'uninstall') await manage(uninstall);
else {
  console.error('usage: 0v5rvi5w serve | claude [args…] | install [--dry-run] | uninstall [--dry-run]');
  process.exit(1);
}
