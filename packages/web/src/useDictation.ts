import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { VoiceEngine } from '@0v5rvi5w/service/voice';
import { canCapture } from './capture';
import { browserRecognizer, listen, type Handlers, type RecognizerClass } from './dictation';
import { pickEngine } from './engine';
import { listenNemotron } from './nemotron';
import { refreshVoice, useVoice } from './voiceApi';

/** How long a stopped recogniser gets to deliver its last words and end. */
const STOP_WAIT_MS = 1000;

interface Session { engine: VoiceEngine; stop(): void; cancel(): void }

export type DictationState = 'unsupported' | 'ready' | 'downloading' | 'listening' | 'finishing';

/**
 * Speech to text, recognised on this machine: by the browser, or by the service's Nemotron engine. `onText`
 * gets everything said since `start()`, again each time it is revised. `stop()` lets the engine finish the
 * words already spoken; `cancel()` drops them, and nothing is reported after it.
 */
export function useDictation(o: {
  onText(spoken: string): void;
  onFailure(reason: string): void;
  Rec?: RecognizerClass;
  lang?: string;
}): { state: DictationState; engine?: VoiceEngine; fallback: boolean; start(): void; stop(): void; cancel(): void } {
  const Rec = useMemo(() => o.Rec ?? browserRecognizer(), [o.Rec]);
  const voice = useVoice();
  // Until the service has said which engine is saved, the page dictates as it did before there was a choice.
  const pick = voice
    ? pickEngine(voice.engine, { browser: Rec !== undefined, nemotron: voice.nemotron.state === 'installed' && canCapture() })
    : { engine: Rec ? ('browser' as const) : undefined, fallback: false };
  const [phase, setPhase] = useState<'ready' | 'downloading' | 'listening' | 'finishing'>('ready');
  const session = useRef<Session | undefined>();
  const cb = useRef(o);
  cb.current = o;

  const cancel = () => {
    const s = session.current;
    if (!s) return;
    session.current = undefined;
    setPhase('ready');
    s.cancel();
  };
  const stop = () => {
    const s = session.current;
    if (!s) return;
    s.stop();
    // The browser delivers the last words after stop() and before it ends, so the session stays until then.
    // Nemotron says when it is done, and gives up by itself if the service goes quiet.
    if (s.engine === 'browser') setTimeout(() => { if (session.current === s) cancel(); }, STOP_WAIT_MS);
  };
  const start = () => {
    // A page that could not ask the service when it opened asks again: this dictation is not held up for it.
    if (voice === null) void refreshVoice();
    if (!pick.engine || session.current) return;
    const engine = pick.engine;
    // Shown as listening from the first moment: getting ready takes a moment and has no state of its own.
    setPhase('listening');
    const handlers: Handlers = {
      onPhase: p => { if (session.current === s) setPhase(p); },
      onText: t => { if (session.current === s) cb.current.onText(t); },
      onEnd: failure => {
        if (session.current === s) { session.current = undefined; setPhase('ready'); }
        if (failure) cb.current.onFailure(failure);
        // The engine may have stopped loading or been removed: the next dictation goes by what the service says now.
        if (failure && engine === 'nemotron') void refreshVoice();
      },
    };
    // The session is in place before the engine starts: an engine may report from inside its own start.
    const s: Session = { engine, stop: () => {}, cancel: () => {} };
    session.current = s;
    if (engine === 'nemotron') {
      const n = listenNemotron(handlers);
      s.stop = n.stop; s.cancel = n.cancel;
    } else {
      const b = listen(Rec!, cb.current.lang ?? (globalThis.navigator?.language || 'en-US'), handlers);
      s.stop = b.stop; s.cancel = b.stop;
    }
  };
  useEffect(() => () => { session.current?.cancel(); session.current = undefined; }, []);

  return { state: pick.engine ? phase : 'unsupported', engine: pick.engine, fallback: pick.fallback, start, stop, cancel };
}
