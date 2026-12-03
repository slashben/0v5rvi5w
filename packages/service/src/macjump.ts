import { isAbsolute } from 'node:path';
import type { ExtHub } from './exthub.js';
import type { JumpResult } from './http.js';
import { DESKTOP_TIMEOUT_MS, JUMP_SCRIPT, osaFailure, type Osa, type OsaResult } from './macdesktop.js';
import type { Store } from './store.js';
import { terminalChains, tmuxSessionOf, type TerminalDeps } from './terminal.js';

export interface MacJumpDeps extends TerminalDeps {
  store: Pick<Store, 'entry'>; hub: Pick<ExtHub, 'windowForPid' | 'show'>;
  /** A process's base name, and its full path when the process table has one. */
  comm: (pid: number) => string | undefined; exeOf: (pid: number) => string | undefined;
  osa: Osa;
  /** Runs /usr/bin/open with these arguments; rejects when it fails. */
  open: (args: string[]) => Promise<void>;
  exists: (path: string) => boolean;
  /** Waits between raising Claude Desktop and opening its link; a real timer unless a test passes one. */
  sleep?: (ms: number) => Promise<void>;
}

export const DESKTOP_BUNDLE_ID = 'com.anthropic.claudefordesktop';
/** Seen by hand: the app ignored a link sent while it was in the background, and took one sent a second after raising. */
export const DESKTOP_LINK_DELAY_MS = 1000;
/** The link Claude Desktop opens a session with. The id is the registry's `hostSessionId`, already checked for shape. */
export function desktopLink(hostSessionId: string): string {
  return `claude://code/continue?session=${hostSessionId}`;
}

const fail = (reason: string): JumpResult => ({ ok: false, reason });

/** The outermost application bundle a program lives in: helpers sit in bundles nested inside their app's. */
export function bundleOf(exe: string | undefined): string | undefined {
  if (!exe || !exe.startsWith('/')) return undefined;
  const end = exe.indexOf('.app/');
  return end === -1 ? undefined : exe.slice(0, end + '.app'.length);
}

/**
 * Jump on macOS. A Claude Desktop session has no terminal: the app is raised, then asked to open the session
 * (the app may ignore the link, so raising alone counts). Otherwise tried in this order across every chain that leads to a window showing the session: a VS Code
 * window with the extension, a Terminal tab (by tty, so the exact tab), then whatever app the chain is in,
 * which can only be brought to the front. Nothing is typed or changed in any window.
 */
export function makeMacJump(deps: MacJumpDeps): (key: string) => Promise<JumpResult> {
  const { store, hub } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const bundleIn = (chain: number[]): string | undefined => {
    for (const pid of chain) { const b = bundleOf(deps.exeOf(pid)); if (b) return b; }
    return undefined;
  };
  const front = async (args: string[]): Promise<JumpResult> => {
    try { await deps.open(args); return { ok: true }; } catch { return fail('the app could not be brought to the front'); }
  };

  return async key => {
    const e = store.entry(key);
    if (!e) return fail('session not found');
    if (e.kind === 'bg') return fail(`background session, use \`claude attach ${e.name ?? e.sessionId}\``);

    if (e.entrypoint === 'claude-desktop') {
      try { await deps.open(['-b', DESKTOP_BUNDLE_ID]); } catch { return fail('Claude Desktop could not be brought to the front'); }
      if (e.hostSessionId !== undefined) {
        await sleep(DESKTOP_LINK_DELAY_MS);
        try { await deps.open([desktopLink(e.hostSessionId)]); } catch { /* the app is in front; the link is best effort */ }
      }
      return { ok: true };
    }

    const tmux = tmuxSessionOf(e.pid, deps);
    if (tmux && tmux.clients.length === 0) return fail(`tmux session is detached; attach with \`tmux attach -t ${tmux.name}\``);
    const chains = terminalChains(e.pid, deps);

    for (const chain of chains) {
      if (!hub.windowForPid(chain)) continue;
      let shown: Awaited<ReturnType<typeof hub.show>>;
      try { shown = await hub.show(chain); } catch { return fail('VS Code did not respond'); }
      if (!shown.ok) return fail('VS Code did not respond');
      const bundle = bundleIn(chain);
      if (!bundle) return fail('window not found');
      // Opening the path the window already has focuses that window. The path comes from the extension: untrusted.
      const path = shown.workspacePath;
      const usable = path !== undefined && isAbsolute(path) && !path.includes('\0') && deps.exists(path);
      return front(['-a', bundle, ...(usable ? [path] : [])]);
    }

    for (const chain of chains) {
      if (!chain.some(p => deps.comm(p) === 'Terminal')) continue;
      // The tab's tty is the session's own, or one further up when the session runs under a pty of its own.
      const ttys = [...new Set(chain.map(p => deps.ttyOf?.(p)).filter((t): t is string => t !== undefined))];
      if (ttys.length === 0) return fail('window not found');
      let r: OsaResult;
      try { r = await deps.osa(JUMP_SCRIPT, ttys, { timeoutMs: DESKTOP_TIMEOUT_MS }); } catch { return fail('Terminal could not be raised'); }
      if (r.code !== 0 || r.timedOut) return fail(osaFailure(r, 'Terminal could not be raised'));
      return r.stdout.trim() === 'ok' ? { ok: true } : fail('window not found');
    }

    for (const chain of chains) {
      const bundle = bundleIn(chain);
      if (bundle) return front(['-a', bundle]);
    }
    return fail('terminal not recognized');
  };
}
