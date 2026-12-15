import { fork } from 'node:child_process';
import { join } from 'node:path';

export interface Child {
  send(m: unknown): void;
  on(ev: 'message', h: (m: any) => void): void;
  on(ev: 'exit', h: () => void): void;
  /** The child could not be started, or its channel broke. Without a listener Node would end the service. */
  on(ev: 'error', h: (err: Error) => void): void;
  kill(): void;
}
export interface Session { audio(pcm: Float32Array): void; end(): void; drop(): void }
export interface SessionEvents { onPartial(text: string): void; onFinal(text: string): void; onFailure(reason: string): void }

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0];
/** A child whose channel has closed refuses the message; its exit or error is on the way and says the rest. */
function send(live: Live, m: unknown): void { try { live.child.send(m); } catch { /* see above */ } }

interface Live { child: Child; ready: boolean; /** Drops the child has not acknowledged yet: what it says until then is about an old session. */ stale: number }

/**
 * Runs the decoder child: started by the first dictation, kept while dictations come, stopped after `idleMs`
 * without one. One dictation at a time. Audio that arrives while the model loads is held and sent in order.
 */
export class DecoderHost {
  private live?: Live;
  private session?: { ev: SessionEvents; held: unknown[] };
  private idle?: ReturnType<typeof setTimeout>;

  constructor(private deps: {
    spawn(): Child; idleMs: number; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout;
    onLoadFailure?(reason: string): void;
  }) {}

  busy(): boolean { return this.session !== undefined; }

  open(ev: SessionEvents): Session | undefined {
    if (this.session) return undefined;
    if (this.idle !== undefined) { this.deps.clearTimer(this.idle); this.idle = undefined; }
    let live: Live;
    try { live = this.live ??= this.start(); } catch (err) {
      // Said a moment later, so that the caller has its session in hand when the failure arrives.
      const reason = reasonOf(err);
      queueMicrotask(() => { this.deps.onLoadFailure?.(reason); ev.onFailure(reason); });
      return { audio: () => {}, end: () => {}, drop: () => {} };
    }
    const mine = this.session = { ev, held: [] as unknown[] };
    const say = (m: unknown): void => {
      if (this.session !== mine || this.live !== live) return;
      if (live.ready) send(live, m); else mine.held.push(m);
    };
    say({ t: 'open' });
    return {
      audio: pcm => say({ t: 'audio', pcm }),
      end: () => say({ t: 'end' }),
      drop: () => {
        if (this.session !== mine) return;
        // A child that never heard of this session has nothing to discard.
        if (live.ready && this.live === live) { live.stale += 1; send(live, { t: 'drop' }); }
        this.release();
      },
    };
  }

  stop(): void {
    const live = this.live;
    if (!live) return;
    this.live = undefined;
    if (this.idle !== undefined) { this.deps.clearTimer(this.idle); this.idle = undefined; }
    this.fail('Nemotron was stopped');
    live.child.kill();
  }

  private start(): Live {
    const live: Live = { child: this.deps.spawn(), ready: false, stale: 0 };
    let fault: string | undefined;
    live.child.on('message', m => {
      if (this.live !== live) return;
      if (m?.t === 'ready') {
        live.ready = true;
        const s = this.session;
        if (s) { for (const h of s.held) send(live, h); s.held = []; }
        return;
      }
      if (m?.t === 'fault') { fault = String(m.reason); return; }
      if (m?.t === 'dropped') { live.stale = Math.max(0, live.stale - 1); return; }
      if (live.stale > 0 || !this.session) return;
      if (m?.t === 'partial') this.session.ev.onPartial(String(m.text));
      else if (m?.t === 'final') { const s = this.session; this.release(); s.ev.onFinal(String(m.text)); }
    });
    /** The child is gone, by exit or by error, whichever is heard first. */
    const gone = (why?: string): void => {
      if (this.live !== live) return;
      this.live = undefined;
      if (this.idle !== undefined) { this.deps.clearTimer(this.idle); this.idle = undefined; }
      if (live.ready) { this.fail('Nemotron stopped unexpectedly'); return; }
      const reason = fault ?? why ?? 'Nemotron could not be started';
      this.deps.onLoadFailure?.(reason);
      this.fail(reason);
    };
    live.child.on('exit', () => gone());
    live.child.on('error', err => { gone(reasonOf(err)); try { live.child.kill(); } catch { /* never started */ } });
    return live;
  }

  /** Ends the session without a word to it, and starts the idle clock. */
  private release(): void {
    this.session = undefined;
    if (this.live) this.idle = this.deps.setTimer(() => { this.idle = undefined; this.stop(); }, this.deps.idleMs);
  }

  private fail(reason: string): void {
    const s = this.session;
    if (!s) return;
    this.session = undefined;
    s.ev.onFailure(reason);
  }
}

/** Starts the real child with the service's own Node. The native files are found through the library path. */
export function realSpawn(node: string, script: string, dir: string, nativeName: string): () => Child {
  const lib = join(dir, 'node_modules', nativeName);
  const front = (old: string | undefined): string => (old ? `${lib}:${old}` : lib);
  return () => fork(script, [dir], {
    execPath: node, serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: { ...process.env, LD_LIBRARY_PATH: front(process.env.LD_LIBRARY_PATH), DYLD_LIBRARY_PATH: front(process.env.DYLD_LIBRARY_PATH) },
  });
}
