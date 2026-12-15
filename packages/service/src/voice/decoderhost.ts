import { fork } from 'node:child_process';
import { join } from 'node:path';

export interface Child {
  send(m: unknown): void;
  on(ev: 'message', h: (m: any) => void): void;
  on(ev: 'exit', h: () => void): void;
  kill(): void;
}
export interface Session { audio(pcm: Float32Array): void; end(): void; drop(): void }
export interface SessionEvents { onPartial(text: string): void; onFinal(text: string): void; onFailure(reason: string): void }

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
    const mine = this.session = { ev, held: [] as unknown[] };
    const live = this.live ??= this.start();
    const say = (m: unknown): void => {
      if (this.session !== mine || this.live !== live) return;
      if (live.ready) live.child.send(m); else mine.held.push(m);
    };
    say({ t: 'open' });
    return {
      audio: pcm => say({ t: 'audio', pcm }),
      end: () => say({ t: 'end' }),
      drop: () => {
        if (this.session !== mine) return;
        // A child that never heard of this session has nothing to discard.
        if (live.ready && this.live === live) { live.stale += 1; live.child.send({ t: 'drop' }); }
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
        if (s) { for (const h of s.held) live.child.send(h); s.held = []; }
        return;
      }
      if (m?.t === 'fault') { fault = String(m.reason); return; }
      if (m?.t === 'dropped') { live.stale = Math.max(0, live.stale - 1); return; }
      if (live.stale > 0 || !this.session) return;
      if (m?.t === 'partial') this.session.ev.onPartial(String(m.text));
      else if (m?.t === 'final') { const s = this.session; this.release(); s.ev.onFinal(String(m.text)); }
    });
    live.child.on('exit', () => {
      if (this.live !== live) return;
      this.live = undefined;
      if (this.idle !== undefined) { this.deps.clearTimer(this.idle); this.idle = undefined; }
      if (live.ready) { this.fail('Nemotron stopped unexpectedly'); return; }
      const reason = fault ?? 'Nemotron could not be started';
      this.deps.onLoadFailure?.(reason);
      this.fail(reason);
    });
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
