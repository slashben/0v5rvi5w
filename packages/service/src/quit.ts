import type { Typist } from './control.js';
import type { JumpResult } from './http.js';
import { sameStart, type RegistryEntry } from './registry.js';
import type { SessionView } from './store.js';

/** Longest wait for an interrupted turn to stop. */
export const INTERRUPT_TIMEOUT_MS = 10_000;
/** Pause after Ctrl+C: Claude Code shows "press Ctrl-C again to exit" for a moment. */
export const CLEAR_DELAY_MS = 1500;
/** Longest wait for the process to exit after /quit. */
export const END_TIMEOUT_MS = 10_000;
const POLL_MS = 250;

export interface QuitDeps {
  view(key: string): SessionView | undefined;
  entry(key: string): Pick<RegistryEntry, 'pid' | 'procStart' | 'status'> | undefined;
  typistFor(key: string): Typist | undefined;
  alive(pid: number, procStart: string | undefined): boolean;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Sessions a typed command sequence is running for; shared with the connector so the two never type side by side. */
  busy?: Set<string>;
}

/** True while `pid` is the same process: it exists and, when `procStart` is known, still has that start time. */
export function processAlive(procStartOf: (pid: number) => string | undefined): QuitDeps['alive'] {
  return (pid, procStart) => {
    const cur = procStartOf(pid);
    return cur !== undefined && (procStart === undefined || sameStart(cur, procStart));
  };
}

const refuse = (reason: string): JumpResult => ({ ok: false, reason });
const PENDING = 'answer the pending request first';
const DONE: JumpResult = { ok: true };

/**
 * Ends a session by typing /quit into it: interrupt a running turn, wait for it to stop, clear the input
 * line, type /quit, wait for the process to exit. "Ended" always means the process is gone: a session can
 * leave the store for a moment (an end hook) while its process is still alive.
 */
export class Quitter {
  private running = new Set<string>();
  constructor(private deps: QuitDeps) {}

  async quit(key: string): Promise<JumpResult> {
    const { deps } = this;
    const view = deps.view(key);
    const entry = deps.entry(key);
    if (!view || !entry) return refuse('session not found');
    // No terminal on the message route: the command would reach the session's Claude as a message and start a turn.
    if (view.control === 'message') return refuse('not available for a message route');
    if (view.awaitingAnswer) return refuse(PENDING);
    const typist = deps.typistFor(key);
    if (!typist) return refuse('no control route for this session');
    if (this.running.has(key)) return refuse('already quitting');
    if (deps.busy?.has(key)) return refuse('Remote Control is connecting, try again in a moment');
    const { pid, procStart } = entry;
    const gone = () => !deps.alive(pid, procStart);
    const waiting = () => deps.view(key)?.awaitingAnswer === true;
    const idle = () => deps.entry(key)?.status === 'idle';

    this.running.add(key);
    deps.busy?.add(key);
    try {
      // "blocked" with nothing to answer is an approved tool still running: a turn to interrupt.
      if (view.state === 'working' || view.state === 'blocked') {
        const r = await typist.interrupt();
        if (!r.ok) return r;
        // The tracked state lags an Esc interrupt by seconds; the registry's own status does not.
        const start = deps.now();
        for (;;) {
          if (gone()) return DONE;
          if (waiting()) return refuse(PENDING);
          if (idle()) break;
          if (deps.now() - start >= INTERRUPT_TIMEOUT_MS) return refuse('the session did not stop working');
          await deps.sleep(POLL_MS);
        }
      }
      if (gone()) return DONE;
      // Text in the input line (an interrupted prompt comes back there) would be sent along with /quit.
      const cleared = await typist.clearInput();
      if (!cleared.ok) return cleared;
      await deps.sleep(CLEAR_DELAY_MS);
      if (gone()) return DONE;
      const typed = await typist.prompt('/quit', () => idle() && deps.view(key) !== undefined && !waiting());
      if (!typed.ok) return typed;
      const start = deps.now();
      for (;;) {
        if (gone()) return DONE;
        if (deps.now() - start >= END_TIMEOUT_MS) return refuse('/quit was sent, but the session is still running');
        await deps.sleep(POLL_MS);
      }
    } catch {
      return refuse('quit failed');
    } finally {
      this.running.delete(key);
      deps.busy?.delete(key);
    }
  }
}
