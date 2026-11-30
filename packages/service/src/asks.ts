import { randomUUID } from 'node:crypto';
import { buildDecision, inputKey, toAskView, type Answer, type AskView, type HookPayload } from '@0v5rvi5w/core';

export const ASK_HOLD_MS = 24 * 60 * 60 * 1000;
export type AskOutcome = { status: 200; body: object } | { status: 204 };

interface Held {
  id: string; sessionKey: string; sessionId?: string; p: HookPayload; view: AskView;
  /** Arrival order, compared with `blocked` (a counter, not a clock: two events can share a millisecond). */
  seq: number;
  resolve: (o: AskOutcome) => void; timer: NodeJS.Timeout;
}

const END_EVENTS = new Set(['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd']);

/** Permission requests held open until answered, released, or timed out. */
export class Asks {
  private held = new Map<string, Held>(); // insertion order = arrival order
  private listeners = new Set<() => void>();
  private answered = new Map<string, number>(); // session key → time of the last successful panel answer
  private blocked = new Map<string, number>(); // session key → arrival order of the last blocking hook event
  private seq = 0;

  constructor(private now: () => number = Date.now) {}

  /** `sessionId` is the session id the key had when the request arrived (see releaseOtherSessions). */
  hold(sessionKey: string, p: HookPayload, sessionId?: string): { id: string; done: Promise<AskOutcome> } {
    for (const h of [...this.held.values()]) {
      if (h.sessionKey === sessionKey && h.p.agent_id === p.agent_id) this.finish(h, { status: 204 }, false);
    }
    const id = randomUUID();
    let resolve!: (o: AskOutcome) => void;
    const done = new Promise<AskOutcome>(r => { resolve = r; });
    const timer = setTimeout(() => { const h = this.held.get(id); if (h) this.finish(h, { status: 204 }); }, ASK_HOLD_MS);
    timer.unref();
    this.held.set(id, { id, sessionKey, sessionId, p, view: toAskView(id, p, this.now()), resolve, timer, seq: ++this.seq });
    this.emit();
    return { id, done };
  }

  answer(sessionKey: string, a: Answer): { ok: true } | { ok: false; reason: string } {
    const h = this.held.get(a.askId);
    if (!h || h.sessionKey !== sessionKey) return { ok: false, reason: 'request no longer pending' };
    const d = buildDecision(h.p, a);
    if (!d.ok) return d;
    // A blocking event newer than this ask is a dialog of its own (maybe unheld): it stays unanswered.
    if ((this.blocked.get(sessionKey) ?? 0) < h.seq) this.answered.set(sessionKey, this.now());
    this.finish(h, { status: 200, body: d.body });
    return { ok: true };
  }

  release(id: string): void {
    const h = this.held.get(id);
    if (h) this.finish(h, { status: 204 });
  }

  onHook(sessionKey: string, p: HookPayload): void {
    const ev = p.hook_event_name;
    const mine = [...this.held.values()].filter(h => h.sessionKey === sessionKey);
    if (ev === 'PostToolUse' || ev === 'PostToolUseFailure') {
      // AskUserQuestion's input comes back with the answers added, so it matches on tool and agent alone.
      const key = inputKey(p.tool_input);
      this.releaseMany(mine.filter(h =>
        h.p.agent_id === p.agent_id && h.p.tool_name === p.tool_name
        && (p.tool_name === 'AskUserQuestion' || inputKey(h.p.tool_input) === key)));
    } else if (END_EVENTS.has(ev)) {
      this.releaseMany(mine);
    }
  }

  prune(liveKeys: Set<string>): void {
    for (const k of [...this.answered.keys()]) if (!liveKeys.has(k)) this.answered.delete(k);
    for (const k of [...this.blocked.keys()]) if (!liveKeys.has(k)) this.blocked.delete(k);
    this.releaseMany([...this.held.values()].filter(h => !liveKeys.has(h.sessionKey)));
  }

  /** Releases every held ask of a session (it went idle without a hook saying so) and forgets its answer time. */
  releaseSession(sessionKey: string): void {
    this.answered.delete(sessionKey);
    this.blocked.delete(sessionKey);
    this.releaseMany([...this.held.values()].filter(h => h.sessionKey === sessionKey));
  }

  /**
   * Releases asks of `sessionKey` held for a session id other than `sessionId` (/clear, pid reuse).
   * The blocking record is kept: the last blocking event may belong to the new session id, and keeping
   * it can only withhold a mark, never set one.
   */
  releaseOtherSessions(sessionKey: string, sessionId: string): void {
    const stale = [...this.held.values()].filter(h =>
      h.sessionKey === sessionKey && h.sessionId !== undefined && h.sessionId !== sessionId);
    if (stale.length) this.answered.delete(sessionKey);
    this.releaseMany(stale);
  }

  /**
   * Records a blocking hook event (a permission request or AskUserQuestion), called before any ask for it
   * is held. It opens a new dialog nobody answered yet: the panel answer is forgotten, and answering an
   * ask that arrived before this event does not set it again.
   */
  noteBlocking(sessionKey: string): void {
    this.blocked.set(sessionKey, ++this.seq);
    if (this.answered.delete(sessionKey)) this.emit();
  }

  /** Time of the last successful panel answer for a session, if any. */
  answeredAt(sessionKey: string): number | undefined {
    return this.answered.get(sessionKey);
  }

  releaseAll(): void {
    this.releaseMany([...this.held.values()]);
  }

  views(sessionKey: string): AskView[] {
    return [...this.held.values()].filter(h => h.sessionKey === sessionKey).map(h => h.view);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private releaseMany(hs: Held[]): void {
    if (!hs.length) return;
    for (const h of hs) this.finish(h, { status: 204 }, false);
    this.emit();
  }

  private finish(h: Held, o: AskOutcome, notify = true): void {
    if (!this.held.delete(h.id)) return;
    clearTimeout(h.timer);
    h.resolve(o);
    if (notify) this.emit();
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }
}
