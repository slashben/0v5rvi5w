import type { Typist } from './control.js';
import type { JumpResult } from './http.js';
import type { RegistryEntry } from './registry.js';
import type { SessionView } from './store.js';

/** Longest wait for the registry to show the session connected (normally about a second). */
export const CONNECT_TIMEOUT_MS = 10_000;
/** A dialog in the terminal (first-use confirmation, not logged in) looks the same from here: no field. */
export const NOT_CONNECTED = 'Remote Control did not connect. Finish in the terminal.';
const POLL_MS = 250;

export interface ConnectDeps {
  view(key: string): SessionView | undefined;
  entry(key: string): Pick<RegistryEntry, 'bridgeSessionId'> | undefined;
  typistFor(key: string): Typist | undefined;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Sessions a typed command sequence is running for; shared with the quitter so the two never type side by side. */
  busy?: Set<string>;
}

const refuse = (reason: string): JumpResult => ({ ok: false, reason });
const NOT_FOUND = 'session not found';
const DONE: JumpResult = { ok: true };

/**
 * Turns Remote Control on by typing /remote-control into the session, then waits for the registry to
 * show it. The command is never typed into a connected or connecting session: there it opens a status
 * panel instead.
 */
export class Connector {
  private running = new Set<string>();
  constructor(private deps: ConnectDeps) {}

  async connect(key: string): Promise<JumpResult> {
    const { deps } = this;
    const view = deps.view(key);
    const entry = deps.entry(key);
    if (!view || !entry) return refuse(NOT_FOUND);
    // No terminal on the message route: the command would reach the session's Claude as a message and start a turn.
    if (view.control === 'message') return refuse('not available for a message route');
    if (entry.bridgeSessionId) return DONE;
    // The prompt rule: Enter would land in whatever dialog is open.
    const clear = (v: SessionView | undefined) => !!v && v.state !== 'blocked' && v.asks.length === 0;
    if (!clear(view)) return refuse('answer the pending request first');
    const typist = deps.typistFor(key);
    if (!typist) return refuse('no control route for this session');
    if (this.running.has(key)) return refuse('already connecting');
    if (deps.busy?.has(key)) return refuse('the session is quitting');

    this.running.add(key);
    deps.busy?.add(key);
    try {
      const typed = await typist.prompt('/remote-control', () => clear(deps.view(key)));
      if (!typed.ok) return typed;
      const start = deps.now();
      for (;;) {
        const e = deps.entry(key);
        if (!e) return refuse(NOT_FOUND);
        if (e.bridgeSessionId) return DONE;
        if (deps.now() - start >= CONNECT_TIMEOUT_MS) return refuse(NOT_CONNECTED);
        await deps.sleep(POLL_MS);
      }
    } catch {
      return refuse('connect failed');
    } finally {
      this.running.delete(key);
      deps.busy?.delete(key);
    }
  }
}
