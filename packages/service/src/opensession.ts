import type { SessionSpec } from './ticket.js';

export interface EnterDeps {
  /** Collects the one-use ticket (see takeTicket). */
  take: (id: string) => SessionSpec | undefined;
  chdir: (dir: string) => void;
  /** The environment the session will inherit; changed in place. */
  env: Record<string, string | undefined>;
}
export type Entered = { ok: true; args: string[] } | { ok: false; message: string };

/**
 * What `0v5rvi5w open-session <id>` does before it becomes the session: collect the ticket, enter its folder
 * and point Claude Code at its config folder. The shell of the new window may carry a CLAUDE_CONFIG_DIR of
 * its own, so the default folder means unsetting it.
 */
export function enterSession(id: string, deps: EnterDeps): Entered {
  const spec = deps.take(id);
  if (!spec) return { ok: false, message: 'this launch has expired' };
  try { deps.chdir(spec.cwd); } catch { return { ok: false, message: `cannot open ${spec.cwd}` }; }
  if (spec.configDir === null) delete deps.env.CLAUDE_CONFIG_DIR;
  else deps.env.CLAUDE_CONFIG_DIR = spec.configDir;
  return { ok: true, args: spec.args };
}
