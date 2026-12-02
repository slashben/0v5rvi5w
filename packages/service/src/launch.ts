import { execFile, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import type { JumpResult } from './http.js';
import { shouldWrap } from './wrap.js';
import type { TmuxResolver } from './tmuxpath.js';
import { RECORDED_MODEL, type ResumeTarget } from './history.js';
import type { SessionSpec } from './ticket.js';

export const MODELS = ['opus', 'fable', 'sonnet', 'haiku'] as const;
export const DEFAULT_MODEL = 'opus';
/** Longest wait for the terminal client to exit, and then for the wrapper's tmux session to appear. */
export const LAUNCH_TIMEOUT_MS = 10_000;
const POLL_MS = 250;
const MAX_NAME = 200;
const MAX_EXTRA = 4000;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
/** The wrapper names its tmux session `0v5-<pid>` (see planWrap). */
const WRAPPER_SESSION = /^0v5-\d+$/;

/**
 * Splits a line into arguments on whitespace. Single quotes keep everything literal, double quotes allow
 * `\"` and `\\`, a backslash outside quotes takes the next character literally. No expansion of any kind.
 * Returns undefined for an unclosed quote or a trailing backslash.
 */
export function splitArgs(s: string): string[] | undefined {
  const out: string[] = [];
  let cur = '';
  let open = false; // an argument has started (so `""` yields an empty argument)
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = undefined; else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = undefined;
      else if (c === '\\' && (s[i + 1] === '"' || s[i + 1] === '\\')) cur += s[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c; open = true;
    } else if (c === '\\') {
      if (i + 1 >= s.length) return undefined;
      cur += s[++i]; open = true;
    } else if (/\s/.test(c)) {
      if (open) { out.push(cur); cur = ''; open = false; }
    } else {
      cur += c; open = true;
    }
  }
  if (quote) return undefined;
  if (open) out.push(cur);
  return out;
}

export interface LaunchEnv {
  configDirs: string[]; defaultWorkspace?: string; home: string;
  /** The user's shell ($SHELL). */
  shell: string | undefined;
  /** The node binary and the service's own cli.js: the wrapper is run with exactly these. */
  node: string; cli: string;
  isDir: (p: string) => 'dir' | 'file' | 'missing';
}
export type Plan = { ok: true; cmd: 'gnome-terminal'; args: string[] } | { ok: false; reason: string };
/** A request that passed validation, as what to run where; independent of the terminal that will run it. */
export type Checked = { ok: true; spec: SessionSpec } | { ok: false; reason: string };

const refuse = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const expandHome = (p: string, home: string): string =>
  p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p;

/** ~/.claude is Claude Code's default; naming it explicitly would move its global config file, so it is left unset. */
const configDirOf = (configDir: string, home: string): string | null =>
  (configDir.replace(/\/+$/, '') === join(home, '.claude') ? null : configDir);

/** Validates a launch request. `spec.args` are the arguments for `claude`. */
export function checkLaunch(body: unknown, env: LaunchEnv): Checked {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('bad request');
  const { configDir, cwd, model, name, extraArgs } = body as Record<string, unknown>;
  if (typeof configDir !== 'string' || typeof cwd !== 'string' || typeof model !== 'string'
    || typeof name !== 'string' || typeof extraArgs !== 'string') return refuse('bad request');

  if (!env.configDirs.includes(configDir)) return refuse('unknown config folder');
  const dir = expandHome(cwd.trim(), env.home);
  if (!isAbsolute(dir) || dir.includes('\0')) return refuse('workspace must be an absolute path');
  const kind = env.isDir(dir);
  if (kind === 'missing') return refuse('folder not found');
  if (kind === 'file') return refuse('not a folder');
  if (model !== '' && !(MODELS as readonly string[]).includes(model)) return refuse('unknown model');
  if (name.length > MAX_NAME || CONTROL_CHARS.test(name)) return refuse('bad name');
  if (extraArgs.length > MAX_EXTRA || extraArgs.includes('\0')) return refuse('bad extra arguments');
  const extra = splitArgs(extraArgs);
  if (!extra) return refuse('bad extra arguments');
  // The wrapper runs claude without tmux for these, and the window would close as soon as claude exits.
  if (!shouldWrap(extra, { stdinTTY: true, stdoutTTY: true })) return refuse('not an interactive session');

  return { ok: true, spec: {
    cwd: dir, configDir: configDirOf(configDir, env.home),
    args: [...(model ? [`--model=${model}`] : []), ...(name ? [`--name=${name}`] : []), ...extra],
  } };
}

const toPlan = (c: Checked, env: LaunchEnv): Plan =>
  (c.ok ? { ok: true, cmd: 'gnome-terminal', args: terminalArgs(env, c.spec.configDir, c.spec.cwd, c.spec.args) } : c);

/**
 * Validates a launch request and builds the terminal's argv. Every value from the request is its own argv
 * element: the interactive shell (which reads the user's rc file, so the session gets the same environment
 * as one typed in a terminal) only ever runs the fixed script `exec "$@"`.
 */
export function planLaunch(body: unknown, env: LaunchEnv): Plan {
  return toPlan(checkLaunch(body, env), env);
}

/**
 * The terminal's argv: an interactive shell in `cwd` that execs the wrapper with these claude arguments,
 * under `configDir`. Every value is its own argv element; the only script text is the fixed `exec "$@"`.
 */
export function terminalArgs(env: LaunchEnv, configDir: string | null, cwd: string, claude: string[]): string[] {
  const shell = env.shell && ['bash', 'zsh'].includes(basename(env.shell)) ? env.shell : '/bin/bash';
  const dir = configDir === null ? null : configDirOf(configDir, env.home);
  const configEnv = dir === null ? ['-u', 'CLAUDE_CONFIG_DIR'] : [`CLAUDE_CONFIG_DIR=${dir}`];
  return [
    `--working-directory=${cwd}`, '--', shell, '-ic', 'exec "$@"', '_', 'env', ...configEnv,
    env.node, env.cli, 'claude', ...claude,
  ];
}

/**
 * Validates a resume request. The request names only a session and a model; the folder and config folder come
 * from the scanned session (`find`), never from the request.
 */
export function checkResume(body: unknown, find: (id: unknown) => ResumeTarget, env: LaunchEnv): Checked {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('bad request');
  const { sessionId, model } = body as Record<string, unknown>;
  if (typeof sessionId !== 'string' || typeof model !== 'string') return refuse('bad request');
  if (model !== '' && !(MODELS as readonly string[]).includes(model)) return refuse('unknown model');
  const t = find(sessionId);
  if (!t.ok) return refuse(t.reason);
  const { entry } = t;
  const m = model || (entry.model && RECORDED_MODEL.test(entry.model) ? entry.model : '');
  return { ok: true, spec: {
    cwd: entry.cwd, configDir: configDirOf(entry.configDir, env.home),
    args: [...(m ? [`--model=${m}`] : []), '--resume', entry.sessionId],
  } };
}

export function planResume(body: unknown, find: (id: unknown) => ResumeTarget, env: LaunchEnv): Plan {
  return toPlan(checkResume(body, find, env), env);
}

export interface LaunchDeps {
  /** Resolves when the process exits 0; rejects otherwise (`code` is 'ENOENT' when the program is missing). */
  run: (cmd: string, args: string[], timeoutMs: number) => Promise<void>;
  /** tmux session names; rejects when tmux fails, which it also does while no server is running. */
  tmuxSessions: () => Promise<string[]>;
  /** Runs zenity with these arguments; killed when `signal` aborts. Rejects with ENOENT when zenity is missing. */
  pick: (args: string[], signal: AbortSignal) => Promise<{ code: number; stdout: string }>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** When given, opens the session's terminal itself, in place of gnome-terminal and the wait for a tmux session (macOS). */
  open?: (spec: SessionSpec) => Promise<JumpResult>;
  /** When given, shows the folder dialog itself, in place of zenity (macOS). `from` is an existing folder. */
  pickFolder?: (from: string, signal: AbortSignal) => Promise<BrowseResult>;
}
export interface LaunchOptions {
  configDirs: string[]; defaultWorkspace?: string; models: string[]; defaultModel: string; recent: string[]; home: string;
}
export type BrowseResult = { ok: true; path: string } | { ok: false; cancelled: true } | { ok: false; reason: string };

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

export class Launcher {
  private browsing = false;
  private resuming = false;
  constructor(private env: LaunchEnv, private deps: LaunchDeps) {}

  options(recent: string[]): LaunchOptions {
    const { configDirs, defaultWorkspace, home } = this.env;
    return {
      configDirs, ...(defaultWorkspace ? { defaultWorkspace } : {}),
      models: [...MODELS], defaultModel: DEFAULT_MODEL, recent, home,
    };
  }

  private async wrapperSessions(): Promise<string[]> {
    try { return (await this.deps.tmuxSessions()).filter(n => WRAPPER_SESSION.test(n)); } catch { return []; }
  }

  /**
   * Opens the terminal, then waits for a wrapper tmux session that was not there before. The registry file is
   * not the signal: Claude Code can write it late (a trust dialog or a resume picker comes first).
   */
  async launch(body: unknown): Promise<JumpResult> {
    const { open } = this.deps;
    if (open) {
      const checked = checkLaunch(body, this.env);
      return checked.ok ? open(checked.spec) : checked;
    }
    const plan = planLaunch(body, this.env);
    return plan.ok ? this.start(plan) : plan;
  }

  /** Resumes a closed session in a new terminal window. One at a time, so a double click cannot start it twice. */
  async resume(body: unknown, find: (id: unknown) => ResumeTarget): Promise<JumpResult> {
    if (this.resuming) return refuse('a resume is already starting');
    this.resuming = true;
    try {
      const { open } = this.deps;
      if (open) {
        const checked = checkResume(body, find, this.env);
        return checked.ok ? await open(checked.spec) : checked;
      }
      const plan = planResume(body, find, this.env);
      return plan.ok ? await this.start(plan) : plan;
    } finally {
      this.resuming = false;
    }
  }

  private async start(plan: Plan & { ok: true }): Promise<JumpResult> {
    const before = new Set(await this.wrapperSessions());
    try {
      await this.deps.run(plan.cmd, plan.args, LAUNCH_TIMEOUT_MS);
    } catch (err) {
      return refuse(isMissing(err) ? 'gnome-terminal not found' : 'the terminal could not be opened');
    }
    const start = this.deps.now();
    for (;;) {
      if ((await this.wrapperSessions()).some(n => !before.has(n))) return { ok: true };
      if (this.deps.now() - start >= LAUNCH_TIMEOUT_MS) return refuse('The terminal was opened, but the session did not start.');
      await this.deps.sleep(POLL_MS);
    }
  }

  /** Opens the desktop's folder dialog (a web page cannot learn a folder's absolute path). One at a time. */
  async browse(start: unknown, signal: AbortSignal): Promise<BrowseResult> {
    if (this.browsing) return refuse('a folder dialog is already open');
    const asked = typeof start === 'string' ? expandHome(start.trim(), this.env.home) : '';
    const from = isAbsolute(asked) && !asked.includes('\0') && this.env.isDir(asked) === 'dir' ? asked : this.env.home;
    this.browsing = true;
    try {
      if (this.deps.pickFolder) return await this.deps.pickFolder(from, signal);
      const { code, stdout } = await this.deps.pick(
        ['--file-selection', '--directory', '--title=Choose workspace folder', `--filename=${from.replace(/\/+$/, '')}/`], signal);
      if (code === 1) return { ok: false, cancelled: true };
      const path = stdout.replace(/\n$/, '');
      return code === 0 && path ? { ok: true, path } : refuse('the folder dialog failed');
    } catch (err) {
      return refuse(isMissing(err) ? 'zenity not found' : 'the folder dialog failed');
    } finally {
      this.browsing = false;
    }
  }
}

export function isDir(p: string): 'dir' | 'file' | 'missing' {
  try { return statSync(p).isDirectory() ? 'dir' : 'file'; } catch { return 'missing'; }
}

/** Real runners. Programs get argv arrays; nothing goes through a shell. */
export const realLaunchDeps = (tmux: TmuxResolver): LaunchDeps => ({
  run: (cmd, args, timeoutMs) => new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs }, err => (err ? reject(err) : resolve()));
  }),
  tmuxSessions: () => new Promise((resolve, reject) => {
    const tmuxPath = tmux();
    if (!tmuxPath) { reject(new Error('tmux not found')); return; }
    execFile(tmuxPath, ['list-sessions', '-F', '#{session_name}'], { timeout: 5000 }, (err, stdout) =>
      (err ? reject(err) : resolve(String(stdout).split('\n').filter(Boolean))));
  }),
  pick: (args, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) { resolve({ code: 1, stdout: '' }); return; }
    const child = spawn('zenity', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    const abort = (): void => { child.kill(); };
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (d: Buffer) => { if (stdout.length < 8192) stdout += d.toString('utf8'); });
    child.on('error', err => { signal.removeEventListener('abort', abort); reject(err); });
    child.on('close', code => { signal.removeEventListener('abort', abort); resolve({ code: code ?? 1, stdout }); });
  }),
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  now: Date.now,
});
