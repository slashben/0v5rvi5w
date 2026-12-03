import type { ControlHint, ControlRoute } from '@0v5rvi5w/core';
import type { ExtHub } from './exthub.js';
import type { JumpResult } from './http.js';
import type { ancestors as Ancestors, ttyOf as TtyOf } from './proctree.js';
import { canMessage, sendPeerMessage } from './peermsg.js';
import type { RegistryEntry } from './registry.js';
import type { Store } from './store.js';
import type { TmuxResolver } from './tmuxpath.js';
import { cleanPrompt, NOT_SUBMITTED, SUBMIT_DELAY_MS, tmuxTypist, type Run, type TmuxPanes } from './tmux.js';

/** `stillClear` is called right before the submitting Enter; false means a dialog may have opened, so Enter is not sent. */
export interface Typist { prompt(text: string, stillClear: () => boolean): Promise<JumpResult>; interrupt(): Promise<JumpResult>;
  /** Clears the terminal's input line (Ctrl+C). */
  clearInput(): Promise<JumpResult>;
}
export interface ControlDeps {
  store: Store; panes: TmuxPanes;
  /** Asked each time a typist is made. */
  tmuxPath: TmuxResolver; hub: ExtHub;
  ancestors: typeof Ancestors; ttyOf: typeof TtyOf; run?: Run;
  /** A process's command name; used to tell a VS Code terminal from a plain one. */
  comm?: (pid: number) => string | undefined;
  /** Sends over the session's messaging socket; the real sender unless a test passes one. */
  send?: typeof sendPeerMessage;
}

const NO_VSCODE: JumpResult = { ok: false, reason: 'VS Code did not respond' };

/** Types into a VS Code terminal through the extension: bracketed paste, then Enter; ESC for interrupt, Ctrl+C to clear the input. */
export function vscodeTypist(
  hub: ExtHub, pids: number[], sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
): Typist {
  return {
    async prompt(text, stillClear) {
      if (!(await hub.type(pids, '\x1b[200~' + cleanPrompt(text) + '\x1b[201~'))) return NO_VSCODE;
      await sleep(SUBMIT_DELAY_MS);
      if (!stillClear()) return NOT_SUBMITTED;
      return (await hub.type(pids, '\r')) ? { ok: true } : NO_VSCODE;
    },
    async interrupt() {
      return (await hub.type(pids, '\x1b')) ? { ok: true } : NO_VSCODE;
    },
    async clearInput() {
      return (await hub.type(pids, '\x03')) ? { ok: true } : NO_VSCODE;
    },
  };
}

const NO_KEYS: JumpResult = { ok: false, reason: 'not available for a message route' };

/** The message route as a typist: only a prompt can be sent; there are no keys to press. */
export function messageTypist(e: RegistryEntry, send: typeof sendPeerMessage): Typist {
  return {
    async prompt(text, stillClear) { return stillClear() ? send(e, text) : NOT_SUBMITTED; },
    async interrupt() { return NO_KEYS; },
    async clearInput() { return NO_KEYS; },
  };
}

export class Control {
  constructor(private deps: ControlDeps) {}

  private paneOf(entry: RegistryEntry): string | undefined {
    const tty = this.deps.ttyOf(entry.pid);
    return tty === undefined ? undefined : this.deps.panes.paneForTty(tty);
  }

  routeOf(entry: RegistryEntry): ControlRoute {
    if (entry.kind === 'bg') return 'none';
    if (this.paneOf(entry) !== undefined) return 'tmux';
    if (this.deps.hub.windowForPid([entry.pid, ...this.deps.ancestors(entry.pid)])) return 'vscode';
    if (canMessage(entry)) return 'message';
    return 'none';
  }

  /**
   * Set when a session in a plain terminal cannot be typed into because there is no tmux; the message route does
   * not count as typing. A session under VS Code is left out: there the missing route means the extension is not
   * connected. So is a Claude Desktop session, which has no terminal for tmux to hold. With tmux installed, a
   * plain-terminal session on the message route is told how to get the full one.
   */
  hintOf(entry: RegistryEntry): ControlHint | undefined {
    const route = this.routeOf(entry);
    if (entry.kind === 'bg' || route === 'tmux' || route === 'vscode') return undefined;
    if (entry.entrypoint === 'claude-desktop') return undefined;
    if (this.deps.ancestors(entry.pid).some(p => this.deps.comm?.(p) === 'code')) return undefined;
    if (!this.deps.tmuxPath()) return 'tmux-missing';
    // tmux is there, the session was just not started in it: the wrapper gives the full route.
    return route === 'message' ? 'use-wrapper' : undefined;
  }

  typistFor(key: string): Typist | undefined {
    const entry = this.deps.store.entry(key);
    if (!entry) return undefined;
    const route = this.routeOf(entry);
    if (route === 'tmux') {
      const tmuxPath = this.deps.tmuxPath();
      // tmux was there at the last pane refresh and is gone now
      if (!tmuxPath) return undefined;
      return tmuxTypist(tmuxPath, this.paneOf(entry)!, this.deps.run, undefined, this.deps.ttyOf(entry.pid));
    }
    if (route === 'vscode') return vscodeTypist(this.deps.hub, [entry.pid, ...this.deps.ancestors(entry.pid)]);
    if (route === 'message') return messageTypist(entry, this.deps.send ?? sendPeerMessage);
    return undefined;
  }
}
