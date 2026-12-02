import { basename } from 'node:path';
import type { ExtHub } from './exthub.js';
import type { JumpResult } from './http.js';
import type { ancestors as Ancestors, comm as Comm } from './proctree.js';
import { matchTerminal, matchVsCode, type Win, type WindowRaiser } from './raiser.js';
import type { Store } from './store.js';
import { terminalChains, tmuxSessionOf, type TerminalDeps } from './terminal.js';

export interface JumpDeps extends TerminalDeps {
  store: Store; hub: ExtHub; raiser: WindowRaiser; ancestors: typeof Ancestors; comm: typeof Comm;
}

const fail = (reason: string): JumpResult => ({ ok: false, reason });

export function makeJump(deps: JumpDeps): (key: string) => Promise<JumpResult> {
  const { store, hub, raiser } = deps;
  return async key => {
    const e = store.entry(key);
    if (!e) return fail('session not found');
    if (e.kind === 'bg') return fail(`background session, use \`claude attach ${e.name ?? e.sessionId}\``);

    const tmux = tmuxSessionOf(e.pid, deps);
    if (tmux && tmux.clients.length === 0) return fail(`tmux session is detached; attach with \`tmux attach -t ${tmux.name}\``);

    // Each chain leads to one terminal showing the session; the first one recognized is raised.
    const chains = terminalChains(e.pid, deps);
    const isGnome = (chain: number[]) => chain.some(p => (deps.comm(p) ?? '').startsWith('gnome-terminal'));
    let match: ((wins: Win[]) => Win | 'none' | 'ambiguous') | undefined;
    for (const chain of chains) {
      if (hub.windowForPid(chain)) {
        let shown: Awaited<ReturnType<typeof hub.show>>;
        try { shown = await hub.show(chain); } catch { return fail('VS Code did not respond'); }
        if (!shown.ok) return fail('VS Code did not respond');
        const ws = shown.workspaceName ?? '';
        if (ws === '') return fail('this VS Code window has no folder open, so it cannot be found; open a folder in it');
        match = wins => matchVsCode(wins, ws);
        break;
      }
      if (isGnome(chain)) {
        // The wrapper titles its terminal with `[<tmux session>]` (see planWrap); other terminals by folder.
        const byName = tmux ? (wins: Win[]) => matchTerminal(wins, `[${tmux.name}]`) : undefined;
        const folder = basename(e.cwd);
        if (folder === '' && !byName) return fail('window not found');
        match = wins => {
          const named = byName?.(wins) ?? 'none';
          return named !== 'none' || folder === '' ? named : matchTerminal(wins, folder);
        };
        break;
      }
    }
    if (!match) {
      return fail(chains.some(c => c.some(p => deps.comm(p) === 'code')) ? 'VS Code extension not connected' : 'terminal not recognized');
    }

    try {
      const found = match(await raiser.list());
      if (found === 'none') return fail('window not found');
      if (found === 'ambiguous') return fail('ambiguous window');
      await raiser.activate(found.id);
      return { ok: true };
    } catch {
      return fail('window raising unavailable (is Window Calls enabled?)');
    }
  };
}
