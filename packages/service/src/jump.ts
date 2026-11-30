import { basename } from 'node:path';
import type { ExtHub } from './exthub.js';
import type { JumpResult } from './http.js';
import type { ancestors as Ancestors, comm as Comm } from './proctree.js';
import { matchTerminal, matchVsCode, type Win, type WindowRaiser } from './raiser.js';
import type { Store } from './store.js';

export interface JumpDeps {
  store: Store; hub: ExtHub; raiser: WindowRaiser; ancestors: typeof Ancestors; comm: typeof Comm;
}

const fail = (reason: string): JumpResult => ({ ok: false, reason });

export function makeJump(deps: JumpDeps): (key: string) => Promise<JumpResult> {
  const { store, hub, raiser } = deps;
  return async key => {
    const e = store.entry(key);
    if (!e) return fail('session not found');
    if (e.kind === 'bg') return fail(`background session, use \`claude attach ${e.name ?? e.sessionId}\``);

    const chain = [e.pid, ...deps.ancestors(e.pid)];
    const comms = chain.map(p => deps.comm(p) ?? '');
    let match: (wins: Win[]) => Win | 'none' | 'ambiguous';
    if (hub.windowForPid(chain)) {
      let shown: Awaited<ReturnType<typeof hub.show>>;
      try { shown = await hub.show(chain); } catch { return fail('VS Code did not respond'); }
      if (!shown.ok) return fail('VS Code did not respond');
      const ws = shown.workspaceName ?? '';
      if (ws === '') return fail('window not found');
      match = wins => matchVsCode(wins, ws);
    } else if (comms.some(c => c.startsWith('gnome-terminal'))) {
      const folder = basename(e.cwd);
      if (folder === '') return fail('window not found');
      match = wins => matchTerminal(wins, folder);
    } else if (comms.includes('code')) {
      return fail('VS Code extension not connected');
    } else {
      return fail('terminal not recognized');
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
