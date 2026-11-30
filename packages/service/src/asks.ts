import { randomUUID } from 'node:crypto';
import { buildDecision, inputKey, toAskView, type Answer, type AskView, type HookPayload } from '@0v5rvi5w/core';

export const ASK_HOLD_MS = 24 * 60 * 60 * 1000;
export type AskOutcome = { status: 200; body: object } | { status: 204 };

interface Held {
  id: string; sessionKey: string; p: HookPayload; view: AskView;
  resolve: (o: AskOutcome) => void; timer: NodeJS.Timeout;
}

const END_EVENTS = new Set(['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd']);

/** Permission requests held open until answered, released, or timed out. */
export class Asks {
  private held = new Map<string, Held>(); // insertion order = arrival order
  private listeners = new Set<() => void>();

  constructor(private now: () => number = Date.now) {}

  hold(sessionKey: string, p: HookPayload): { id: string; done: Promise<AskOutcome> } {
    for (const h of [...this.held.values()]) {
      if (h.sessionKey === sessionKey && h.p.agent_id === p.agent_id) this.finish(h, { status: 204 }, false);
    }
    const id = randomUUID();
    let resolve!: (o: AskOutcome) => void;
    const done = new Promise<AskOutcome>(r => { resolve = r; });
    const timer = setTimeout(() => { const h = this.held.get(id); if (h) this.finish(h, { status: 204 }); }, ASK_HOLD_MS);
    timer.unref();
    this.held.set(id, { id, sessionKey, p, view: toAskView(id, p, this.now()), resolve, timer });
    this.emit();
    return { id, done };
  }

  answer(sessionKey: string, a: Answer): { ok: true } | { ok: false; reason: string } {
    const h = this.held.get(a.askId);
    if (!h || h.sessionKey !== sessionKey) return { ok: false, reason: 'request no longer pending' };
    const d = buildDecision(h.p, a);
    if (!d.ok) return d;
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
      const key = inputKey(p.tool_input);
      this.releaseMany(mine.filter(h =>
        h.p.agent_id === p.agent_id && h.p.tool_name === p.tool_name && inputKey(h.p.tool_input) === key));
    } else if (END_EVENTS.has(ev)) {
      this.releaseMany(mine);
    }
  }

  prune(liveKeys: Set<string>): void {
    this.releaseMany([...this.held.values()].filter(h => !liveKeys.has(h.sessionKey)));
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
