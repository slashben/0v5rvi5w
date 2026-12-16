#!/usr/bin/env node
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { install, uninstall } from './install/install.js';
import { locate } from './locate.js';
import { Asks } from './asks.js';
import { reconcileAsks } from './asktick.js';
import { claudePathFor, Commands } from './commands.js';
import { Control } from './control.js';
import { ExtHub, focusSeenDue } from './exthub.js';
import { Git, realGitRun } from './git.js';
import { applyHook, createServer } from './http.js';
import { makeJump } from './jump.js';
import { macOpen, macPick, realOsa } from './macdesktop.js';
import { makeMacJump } from './macjump.js';
import { enterSession } from './opensession.js';
import { sweepTickets, takeTicket, ticketDir } from './ticket.js';
import { isDir, Launcher, realLaunchDeps } from './launch.js';
import { History, realHistoryDeps } from './history.js';
import { createProcInfo } from './procinfo.js';
import { processAlive, Quitter } from './quit.js';
import { Connector } from './connect.js';
import { WindowCallsRaiser } from './raiser.js';
import { scanRegistry } from './registry.js';
import { SeenFile } from './seen.js';
import { checkHookScripts, checkHooks, realProbe, serviceChecks, tmuxFix } from './checks.js';
import { Settings } from './settings.js';
import { DecoderHost, realSpawn } from './voice/decoderhost.js';
import { Installer, realInstallerDeps } from './voice/installer.js';
import { nativePin } from './voice/pins.js';
import { VoiceSocket } from './voice/stream.js';
import { Voice } from './voice/voice.js';
import { USAGE, usageFor } from './usage.js';
import { realFetchHealth, runDoctor } from './doctor.js';
import { ColorMap } from './colors.js';
import { drainSpoolIfPending } from './spool.js';
import { Store } from './store.js';
import { sessionFocused } from './terminal.js';
import { makeTick, panesDue, panesWatched } from './tick.js';
import { TmuxPanes } from './tmux.js';
import { resolveTmux } from './tmuxpath.js';
import { RestoreList, SEEN_REFRESH_MS } from './restorelist.js';
import { Workspaces } from './workspaces.js';
import { findOnPath, planWrap, shouldWrap } from './wrap.js';

async function serve(): Promise<void> {
  const layout = locate();
  const config = loadConfig();
  mkdirSync(config.stateDir, { recursive: true });
  // Looked up on each use: a tmux installed after the service started is picked up without a restart.
  const tmuxPath = (): string | undefined => resolveTmux();
  const hub = new ExtHub();
  const asks = new Asks();
  const panes = new TmuxPanes(tmuxPath);
  const proc = createProcInfo();
  const commands = new Commands();
  // Control needs the store and the store needs Control's routes: bind late.
  let control: Control | undefined;
  const store = new Store({
    // A command lookup is a short-lived claude of our own: it is not a session to show.
    scan: () => scanRegistry(config.configDirs, proc.startOf).filter(e => !commands.ownPid(e.pid)),
    seen: new SeenFile(join(config.stateDir, 'seen.json')),
    colors: new ColorMap(join(config.stateDir, 'colors.json')),
    now: Date.now,
    asks: k => asks.views(k),
    answeredAt: k => asks.answeredAt(k),
    control: e => control?.routeOf(e) ?? 'none',
    controlHint: e => control?.hintOf(e),
    controlFix: hint => (hint === 'tmux-missing' ? tmuxFix(process.platform) : undefined),
  });
  control = new Control({ store, panes, tmuxPath, hub, ancestors: proc.ancestors, ttyOf: proc.ttyOf, comm: proc.comm });
  asks.onChange(() => store.touch());
  // Sessions to offer after a restart: every open session is recorded on each store change, before the first scan.
  const restoreList = new RestoreList(join(config.stateDir, 'restore.json'), Date.now);
  store.onChange(() => restoreList.observe(store.sessionIds()));
  // The store reports only visible changes; an idle session must still count as seen.
  setInterval(() => restoreList.observe(store.sessionIds()), SEEN_REFRESH_MS).unref();
  const history = new History(() => config.configDirs, homedir(), realHistoryDeps);
  const running = (): Set<string> => new Set(store.sessionIds());
  const restore = { list: restoreList, view: (ids: string[]) => history.restoreRows(ids, running()) };
  await Promise.all([panes.refresh(), proc.refresh()]);
  store.refresh();
  const drainSpool = (): void => {
    drainSpoolIfPending(join(config.stateDir, 'spool.jsonl'), (p, at) => applyHook({ store, config, asks, restore }, p, at));
  };
  drainSpool();

  const markFocusedSeen = (): void => {
    const f = hub.focusedPidSince();
    if (!f) return;
    const now = Date.now();
    for (const v of store.views()) {
      if (v.state !== 'done-unseen') continue;
      const pid = Number(v.key);
      if (!Number.isInteger(pid) || !sessionFocused(pid, f.pid, { ancestors: proc.ancestors, ttyOf: proc.ttyOf, panes })) continue;
      if (focusSeenDue(f.since, v.stateSince, now)) store.markSeen(v.key);
    }
  };

  // Open browser tabs. With none, and nothing for "seen on focus" to decide, tmux is asked less often; the first tab to connect asks at once.
  let tabs = 0;
  const refreshPanes = (): void => { void panes.refresh().then(() => store.touch()); };
  // Each step first brings the process facts up to date (a ps snapshot on macOS; nothing to do on Linux).
  const tick = makeTick(() => proc.refresh(), n => {
    store.refresh(); drainSpool(); markFocusedSeen();
    reconcileAsks(asks, store);
    const watched = panesWatched(tabs, hub.focusedPidSince() !== undefined, store.views().some(v => v.state === 'done-unseen'));
    if (panesDue(n, watched)) refreshPanes();
  }, err => console.error('refresh failed:', err));
  setInterval(() => { void tick(); }, 1000);

  // macOS has no gnome-terminal, zenity or Window Calls: Terminal and the folder dialog are scripted instead.
  const mac = process.platform === 'darwin';
  const launchDeps = realLaunchDeps(tmuxPath);
  if (mac) {
    const dir = ticketDir(homedir());
    sweepTickets(dir, Date.now());
    launchDeps.open = macOpen({ osa: realOsa, dir, node: process.execPath, cli: layout.cliJs, now: launchDeps.now, sleep: launchDeps.sleep });
    launchDeps.pickFolder = macPick(realOsa);
  }
  const launcher = new Launcher({
    // Read on each use: the Settings tab changes both while the service runs.
    get configDirs() { return config.configDirs; },
    get defaultWorkspace() { return config.defaultWorkspace; },
    home: homedir(), shell: process.env.SHELL,
    node: process.execPath, cli: layout.cliJs, isDir,
  }, launchDeps);
  const jumpDeps = { store, hub, ancestors: proc.ancestors, comm: proc.comm, ttyOf: proc.ttyOf, panes };
  const jump = mac
    ? makeMacJump({
      ...jumpDeps, exeOf: proc.exeOf, osa: realOsa, exists: existsSync,
      open: args => new Promise<void>((resolve, reject) => {
        execFile('/usr/bin/open', args, { timeout: 5000 }, err => (err ? reject(err) : resolve()));
      }),
    })
    : makeJump({ ...jumpDeps, raiser: new WindowCallsRaiser() });
  const settings = new Settings({
    env: process.env, home: homedir(), running: config,
    isDir: p => isDir(p) === 'dir',
    hooks: c => checkHooks(c, homedir()),
    hookScripts: port => checkHookScripts(port, homedir(), layout.assetsDir),
    onApplied: () => store.refresh(),
  });
  // The optional Nemotron dictation engine: downloaded on request, decoded in a child that runs only while used.
  const voiceDir = join(config.dataDir, 'voice');
  const decoderJs = fileURLToPath(new URL('./voice/decoder.js', import.meta.url));
  const nativeName = nativePin(process.platform, process.arch)?.name ?? '';
  const decoderFor = (dir: string, onLoadFailure?: (reason: string) => void): DecoderHost => new DecoderHost({
    spawn: realSpawn(process.execPath, decoderJs, dir, nativeName),
    idleMs: 5 * 60_000, setTimer: setTimeout, clearTimer: clearTimeout, onLoadFailure,
  });
  /** Proves that a freshly unpacked engine loads: an empty dictation that must come back. */
  const loadCheck = (dir: string): Promise<void> => new Promise((resolve, reject) => {
    const probe = decoderFor(dir);
    const done = (err?: Error): void => { clearTimeout(timer); probe.stop(); if (err) reject(err); else resolve(); };
    const timer = setTimeout(() => done(new Error('the model did not load within a minute')), 60_000);
    probe.open({ onPartial: () => {}, onFinal: () => done(), onFailure: reason => done(new Error(reason)) })!.end();
  });
  const installer = new Installer(realInstallerDeps(voiceDir, loadCheck, name => findOnPath(name)));
  installer.sweep();
  const decoder = decoderFor(voiceDir, reason => installer.broken(reason));
  const voice = new Voice({ env: process.env, home: homedir(), running: config, installer, host: decoder });
  const voiceSocket = new VoiceSocket({
    host: decoder, state: () => installer.state(), maxMs: 10 * 60_000, setTimer: setTimeout, clearTimer: clearTimeout,
  });
  const staticDir = layout.webDir;
  // Quit and Remote Control both type a slash command; one at a time per session.
  const typing = new Set<string>();
  const server = createServer({
    store, config, staticDir, asks, control, commands,
    onTabs: count => { const first = tabs === 0 && count > 0; tabs = count; if (first) refreshPanes(); },
    quitter: new Quitter({
      view: k => store.views().find(v => v.key === k),
      entry: k => store.entry(k),
      typistFor: k => control?.typistFor(k),
      alive: processAlive(proc.startOf),
      sleep: ms => new Promise(r => setTimeout(r, ms)),
      now: Date.now,
      busy: typing,
    }),
    connector: new Connector({
      view: k => store.views().find(v => v.key === k),
      entry: k => store.entry(k),
      typistFor: k => control?.typistFor(k),
      sleep: ms => new Promise(r => setTimeout(r, ms)),
      now: Date.now,
      busy: typing,
    }),
    workspaces: new Workspaces(new Git(realGitRun(findOnPath('git') ?? 'git'))),
    launcher, settings, restore, voice,
    health: async () => ({ version: layout.version, node: process.versions.node, checks: await serviceChecks(realProbe()) }),
    resume: {
      list: () => history.list(running()),
      resume: body => launcher.resume(body, id => history.find(id, running())),
    },
    jump,
    ancestors: proc.ancestors, comm: proc.comm,
    claudePath: pid => claudePathFor(pid, process.env.PATH, proc.exeOf),
    onUpgrade: (req, socket, head) => hub.handleUpgrade(req, socket, head),
    onVoiceUpgrade: (req, socket, head) => voiceSocket.handleUpgrade(req, socket, head),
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
  const shutdown = (): void => {
    asks.releaseAll();
    decoder.stop();
    server.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

async function manage(fn: typeof install): Promise<void> {
  try {
    await fn(loadConfig(), { dryRun: process.argv.includes('--dry-run'), onAction: line => console.log(line) });
  } catch (err) {
    console.error(`0v5rvi5w: ${(err as Error).message}`);
    process.exit(1);
  }
}

/** Reports every dependency, one line each; reads only. Exit status 1 when something is a FAIL. */
async function doctor(): Promise<void> {
  const config = loadConfig();
  const { lines, exitCode } = await runDoctor({
    config, layout: locate(), home: homedir(), probe: realProbe(), fetchHealth: realFetchHealth(config.port),
  });
  for (const line of lines) console.log(line);
  process.exit(exitCode);
}

/**
 * Runs in the Terminal window that "New session" opened: collects what to start from the one-use ticket the
 * service wrote, so that no value of the request was ever part of a command line.
 */
function openSession(): void {
  const dir = ticketDir(homedir());
  const entered = enterSession(process.argv[3] ?? '', { take: id => takeTicket(dir, id), chdir: d => process.chdir(d), env: process.env });
  if (!entered.ok) {
    console.error(`0v5rvi5w: ${entered.message}`);
    process.exit(1);
  }
  wrapClaude(entered.args);
}

function wrapClaude(args: string[] = process.argv.slice(3)): void {
  const tty = { stdinTTY: !!process.stdin.isTTY, stdoutTTY: !!process.stdout.isTTY };
  const tmuxPath = resolveTmux();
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
if (cmd === 'serve') await serve();
else if (cmd === 'claude') wrapClaude();
else if (cmd === 'open-session') openSession();
else if (cmd === 'install') await manage(install);
else if (cmd === 'uninstall') await manage(uninstall);
else if (cmd === 'doctor') await doctor();
else if (cmd === '--version' || cmd === '-v') console.log(locate().version);
else {
  const { stream, code } = usageFor(cmd);
  process[stream].write(USAGE + '\n');
  process.exit(code);
}
