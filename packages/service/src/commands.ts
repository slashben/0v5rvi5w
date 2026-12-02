import { spawn as nodeSpawn } from 'node:child_process';
import * as os from 'node:os';
import { join } from 'node:path';
import { linuxExeOf } from './procinfo.js';
import { findOnPath, resolveClaude } from './wrap.js';

export interface SlashCommand { name: string; description: string; argumentHint: string; builtin: boolean }
export interface CommandList { commands: SlashCommand[]; available: boolean }

export const LOOKUP_TIMEOUT_MS = 30_000;
export const FRESH_MS = 5 * 60_000;
export const RETRY_MS = 30_000;
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_COMMANDS = 2000;
const MAX_DESCRIPTION = 300;
const NAME = /^[\w:.-]{1,200}$/;
const REQUEST_ID = '0v5rvi5w-commands';

/**
 * A headless claude that is sent only an `initialize` control request: it answers with its command list
 * and is then killed, so no prompt is sent and no model call is made. Hooks are off so the lookup does not
 * run session-start hooks, and nothing is written to the project's transcripts.
 */
export const LOOKUP_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--settings', '{"disableAllHooks":true}',
];

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const clip = (s: string): string => (s.length > MAX_DESCRIPTION ? `${s.slice(0, MAX_DESCRIPTION - 1)}…` : s);

/** The command list from one line of claude's output, or undefined when the line is not our answer. */
export function parseCommands(line: string): SlashCommand[] | undefined {
  let o: any;
  try { o = JSON.parse(line); } catch { return undefined; }
  const r = o?.type === 'control_response' ? o.response : undefined;
  if (!r || r.request_id !== REQUEST_ID || r.subtype !== 'success' || !Array.isArray(r.response?.commands)) return undefined;
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const c of r.response.commands as unknown[]) {
    const name = str((c as any)?.name);
    // Names starting with __ are claude's internal plumbing, not something to offer.
    if (!NAME.test(name) || name.startsWith('__') || seen.has(name) || out.length >= MAX_COMMANDS) continue;
    seen.add(name);
    out.push({
      name, description: clip(str((c as any).description)), argumentHint: clip(str((c as any).argumentHint)),
      builtin: (c as any).builtin === true,
    });
  }
  return out;
}

/** The environment for a lookup: the service's own, pointed at the session's config directory. */
export function lookupEnv(configDir: string, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): NodeJS.ProcessEnv {
  const out = { ...env };
  // The default directory must stay unset: setting it moves where claude looks for its main config file.
  if (configDir === join(home, '.claude')) delete out.CLAUDE_CONFIG_DIR; else out.CLAUDE_CONFIG_DIR = configDir;
  return out;
}

export interface LookupOpts {
  timeoutMs?: number;
  /** Told the child's pid while it lives, so its own registry entry can be kept off the board. */
  onPid?: (pid: number, alive: boolean) => void;
  spawn?: typeof nodeSpawn;
}

export function lookupCommands(claudePath: string, cwd: string, env: NodeJS.ProcessEnv, opts: LookupOpts = {}): Promise<SlashCommand[]> {
  return new Promise((resolve, reject) => {
    const child = (opts.spawn ?? nodeSpawn)(claudePath, LOOKUP_ARGS, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const pid = child.pid;
    if (pid !== undefined) opts.onPid?.(pid, true);
    let settled = false;
    let buf = '';
    let size = 0;
    const finish = (err: Error | undefined, list?: SlashCommand[]): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGTERM');
      if (err) reject(err); else resolve(list!);
    };
    const timer = setTimeout(() => finish(new Error('command lookup timed out')), opts.timeoutMs ?? LOOKUP_TIMEOUT_MS);
    child.on('error', err => finish(err));
    child.on('exit', () => {
      if (pid !== undefined) opts.onPid?.(pid, false);
      finish(new Error('claude exited before answering'));
    });
    child.stdin!.on('error', () => { /* child exited early; the exit handler reports it */ });
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) return finish(new Error('command lookup output too large'));
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const list = parseCommands(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (list) return finish(undefined, list);
      }
    });
    // stdin stays open: closing it would end the session before it answers.
    child.stdin!.write(`${JSON.stringify({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } })}\n`);
  });
}

/** The binary a running session uses (so the list matches its version), else `claude` on PATH. */
export function claudePathFor(
  pid: number, pathEnv: string | undefined = process.env.PATH, exeOf: (pid: number) => string | undefined = linuxExeOf,
): string {
  if (process.env.OVERVIEW_CLAUDE) return process.env.OVERVIEW_CLAUDE;
  return exeOf(pid) ?? resolveClaude({ ...process.env, PATH: pathEnv }) ?? 'claude';
}

export type Lookup = (claudePath: string, cwd: string, configDir: string) => Promise<SlashCommand[]>;

/**
 * Command lists per (config directory, folder): the list depends on those, not on the individual session.
 * A list is reused for FRESH_MS; after that the old one is still served while a new lookup runs. Concurrent
 * requests share one lookup, and a failed lookup is not retried for RETRY_MS.
 */
export class Commands {
  private cache = new Map<string, { list?: SlashCommand[]; at: number; failedAt?: number; pending?: Promise<void> }>();
  private pids = new Set<number>();
  private lookup: Lookup;
  constructor(lookup?: Lookup, private now: () => number = Date.now) {
    this.lookup = lookup ?? ((claude, cwd, configDir) => lookupCommands(claude, cwd, lookupEnv(configDir), {
      onPid: (pid, alive) => { if (alive) this.pids.add(pid); else this.pids.delete(pid); },
    }));
  }

  /** True for a lookup process of our own, which must not show up as a session. */
  ownPid(pid: number): boolean { return this.pids.has(pid); }

  async get(claudePath: string, cwd: string, configDir: string): Promise<CommandList> {
    const key = `${configDir}\0${cwd}`;
    let rec = this.cache.get(key);
    if (!rec) { rec = { at: 0 }; this.cache.set(key, rec); }
    const r = rec;
    const now = this.now();
    const stale = r.list === undefined || now - r.at >= FRESH_MS;
    const backingOff = r.failedAt !== undefined && now - r.failedAt < RETRY_MS;
    if (stale && !r.pending && !backingOff) {
      r.pending = this.lookup(claudePath, cwd, configDir).then(
        list => { r.list = list; r.at = this.now(); r.failedAt = undefined; },
        () => { r.failedAt = this.now(); },
      ).finally(() => { r.pending = undefined; });
    }
    if (r.list === undefined && r.pending) await r.pending;
    return r.list !== undefined ? { commands: r.list, available: true } : { commands: [], available: false };
  }
}
