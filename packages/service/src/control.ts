import type { ControlRoute } from '@0v5rvi5w/core';
import type { ExtHub } from './exthub.js';
import type { JumpResult } from './http.js';
import type { ancestors as Ancestors, ttyOf as TtyOf } from './proctree.js';
import type { RegistryEntry } from './registry.js';
import type { Store } from './store.js';
import { tmuxTypist, type Run, type TmuxPanes } from './tmux.js';

export interface Typist { prompt(text: string): Promise<JumpResult>; interrupt(): Promise<JumpResult> }
export interface ControlDeps {
  store: Store; panes: TmuxPanes; tmuxPath: string; hub: ExtHub;
  ancestors: typeof Ancestors; ttyOf: typeof TtyOf; run?: Run;
}

const NO_VSCODE: JumpResult = { ok: false, reason: 'VS Code typing not available' };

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
    return 'none';
  }

  typistFor(key: string): Typist | undefined {
    const entry = this.deps.store.entry(key);
    if (!entry) return undefined;
    const route = this.routeOf(entry);
    if (route === 'tmux') {
      return tmuxTypist(this.deps.tmuxPath, this.paneOf(entry)!, this.deps.run, undefined, this.deps.ttyOf(entry.pid));
    }
    if (route === 'vscode') return { prompt: async () => NO_VSCODE, interrupt: async () => NO_VSCODE };
    return undefined;
  }
}
