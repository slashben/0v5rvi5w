import { execFile } from 'node:child_process';
import type { JumpResult } from './http.js';
import type { BrowseResult } from './launch.js';
import { dropTicket, sweepTickets, ticketExists, writeTicket, type SessionSpec } from './ticket.js';

/** What one run of `osascript` gave. `code` is 1 for every AppleScript error; the error number is in `stderr`. */
export interface OsaResult { code: number; stdout: string; stderr: string; timedOut: boolean }
/** Runs a fixed AppleScript with these arguments (`on run argv`). Rejects only when osascript cannot be started. */
export type Osa = (script: string, args: string[], opts: { timeoutMs?: number; signal?: AbortSignal }) => Promise<OsaResult>;

const OSASCRIPT = '/usr/bin/osascript';
/** One limit for a whole launch or jump: the script, and for a launch the wait for the new window. */
export const DESKTOP_TIMEOUT_MS = 10_000;
const POLL_MS = 250;

/**
 * The script is one argument and its values are the next ones: nothing is pasted into the script text.
 * Killed outright at the limit: the callback only comes once the child is gone, and a child that sat out a
 * polite signal (a permission prompt is open) would hold the request past the limit.
 */
export const realOsa: Osa = (script, args, opts) => new Promise((resolve, reject) => {
  execFile(OSASCRIPT, ['-e', script, ...args], { timeout: opts.timeoutMs, killSignal: 'SIGKILL', signal: opts.signal, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
    if (!err) { resolve({ code: 0, stdout: String(stdout), stderr: String(stderr), timedOut: false }); return; }
    const e = err as NodeJS.ErrnoException & { killed?: boolean };
    if (typeof e.code === 'string' && e.code !== 'ABORT_ERR') { reject(err); return; }
    resolve({ code: typeof e.code === 'number' ? e.code : 1, stdout: String(stdout), stderr: String(stderr), timedOut: e.killed === true && e.code !== 'ABORT_ERR' });
  });
});

/**
 * Types one line into a new Terminal window. When Terminal is not running it opens a window of its own at
 * start; that one is used, so the user does not get two.
 */
export const LAUNCH_SCRIPT = `on run argv
  if application "Terminal" is running then
    tell application "Terminal"
      activate
      do script (item 1 of argv)
    end tell
  else
    tell application "Terminal"
      activate
      repeat 50 times
        if (count of windows) > 0 then exit repeat
        delay 0.1
      end repeat
      if (count of windows) > 0 then
        do script (item 1 of argv) in window 1
      else
        do script (item 1 of argv)
      end if
    end tell
  end if
end run`;

/**
 * Selects the first Terminal tab whose tty is one of the arguments (tried in order) and brings its window to the
 * front. The window is held by id: un-minimising or raising it changes its position in the window list.
 */
export const JUMP_SCRIPT = `on run argv
  tell application "Terminal"
    repeat with wanted in argv
      repeat with w in windows
        set wid to id of w
        repeat with tid from 1 to (count of tabs of window id wid)
          if (tty of tab tid of window id wid) is (wanted as text) then
            if miniaturized of window id wid then set miniaturized of window id wid to false
            set selected of tab tid of window id wid to true
            set frontmost of window id wid to true
            activate
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "none"
end run`;

/** The macOS folder dialog, starting in the folder given as the argument; prints the chosen folder. */
export const PICK_SCRIPT = `on run argv
  activate
  return POSIX path of (choose folder with prompt "Choose workspace folder" default location (POSIX file (item 1 of argv)))
end run`;

export const NOT_ALLOWED = 'macOS did not allow this; allow Terminal for "node" in System Settings → Privacy & Security → Automation';
export const NO_ANSWER = 'Terminal did not answer; if macOS is asking for permission, allow it and try again';

/** The reason to show for a failed run: a refused Automation permission (-1743), no answer in time, or `other`. */
export function osaFailure(r: OsaResult, other: string): string {
  if (r.stderr.includes('(-1743)')) return NOT_ALLOWED;
  return r.timedOut ? NO_ANSWER : other;
}

/** Inside single quotes these are the only characters bash, zsh and fish do not all take literally. */
const UNSAFE_IN_QUOTES = /['\\\x00-\x1f\x7f]/;

/**
 * The line Terminal types into the new window's shell. It holds the service's own two paths and the ticket id,
 * never a value from a request. Undefined when a path cannot be quoted the same way in every shell.
 */
export function typedLine(node: string, cli: string, id: string): string | undefined {
  if (UNSAFE_IN_QUOTES.test(node) || UNSAFE_IN_QUOTES.test(cli) || !/^[0-9a-f]{32}$/.test(id)) return undefined;
  return `exec '${node}' '${cli}' open-session ${id}`;
}

export interface MacOpenDeps {
  osa: Osa;
  /** The ticket folder (see ticketDir). */
  dir: string;
  node: string; cli: string;
  now: () => number; sleep: (ms: number) => Promise<void>;
}

/**
 * Opens a Terminal window running the session. The request's values travel in a ticket file that the new
 * window collects; the launch is confirmed when the ticket is gone, which works with and without tmux.
 */
export function macOpen(deps: MacOpenDeps): (spec: SessionSpec) => Promise<JumpResult> {
  const { osa, dir } = deps;
  return async spec => {
    for (const path of [deps.node, deps.cli]) {
      if (UNSAFE_IN_QUOTES.test(path)) return { ok: false, reason: `0v5rvi5w cannot open a terminal from this install path (${path})` };
    }
    sweepTickets(dir, Date.now());
    let id: string;
    try { id = writeTicket(dir, spec); } catch { return { ok: false, reason: 'the terminal could not be opened' }; }
    const line = typedLine(deps.node, deps.cli, id)!;
    let result: OsaResult | undefined;
    try { result = await osa(LAUNCH_SCRIPT, [line], { timeoutMs: DESKTOP_TIMEOUT_MS }); } catch { /* osascript could not be started */ }
    if (!result || result.code !== 0 || result.timedOut) {
      dropTicket(dir, id);
      return { ok: false, reason: result ? osaFailure(result, 'the terminal could not be opened') : 'the terminal could not be opened' };
    }
    // Counted from here: the time the user took to answer the permission prompt is not the shell's.
    const start = deps.now();
    for (;;) {
      if (!ticketExists(dir, id)) return { ok: true };
      if (deps.now() - start >= DESKTOP_TIMEOUT_MS) {
        // Deleted so that a window which opens late cannot start a session. Nothing to delete means the
        // window collected it this instant: only one of the two deletes can succeed.
        if (!dropTicket(dir, id)) return { ok: true };
        return { ok: false, reason: 'The terminal was opened, but the session did not start.' };
      }
      await deps.sleep(POLL_MS);
    }
  };
}

/** The folder dialog. Killing osascript (the page went away) closes it. */
export function macPick(osa: Osa): (from: string, signal: AbortSignal) => Promise<BrowseResult> {
  return async (from, signal) => {
    if (signal.aborted) return { ok: false, cancelled: true };
    let r: OsaResult;
    try { r = await osa(PICK_SCRIPT, [from], { signal }); } catch { return { ok: false, reason: 'the folder dialog failed' }; }
    if (signal.aborted || r.stderr.includes('(-128)')) return { ok: false, cancelled: true };
    const path = r.stdout.replace(/\n$/, '');
    if (r.code !== 0 || path === '') return { ok: false, reason: 'the folder dialog failed' };
    return { ok: true, path: path.length > 1 ? path.replace(/\/+$/, '') || '/' : path };
  };
}
