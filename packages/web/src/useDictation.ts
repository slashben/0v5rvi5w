import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { browserRecognizer, listen, type RecognizerClass } from './dictation';

export type DictationState = 'unsupported' | 'ready' | 'downloading' | 'listening';

/**
 * Speech to text, recognised on the device. `onText` gets everything said since `start()`, again each time the
 * browser revises it. Nothing is reported after `stop()`.
 */
export function useDictation(o: {
  onText(spoken: string): void;
  onFailure(reason: string): void;
  Rec?: RecognizerClass;
  lang?: string;
}): { state: DictationState; start(): void; stop(): void } {
  const Rec = useMemo(() => o.Rec ?? browserRecognizer(), [o.Rec]);
  const [phase, setPhase] = useState<'ready' | 'downloading' | 'listening'>('ready');
  const session = useRef<{ stop(): void } | undefined>();
  const cb = useRef(o);
  cb.current = o;

  const stop = () => {
    const s = session.current;
    if (!s) return;
    session.current = undefined;
    setPhase('ready');
    s.stop();
  };
  const start = () => {
    if (!Rec || session.current) return;
    const lang = cb.current.lang ?? (globalThis.navigator?.language || 'en-US');
    // Shown as listening from the first moment: the availability check takes a moment and has no state of its own.
    setPhase('listening');
    const s = listen(Rec, lang, {
      onPhase: p => { if (session.current === s) setPhase(p); },
      onText: t => { if (session.current === s) cb.current.onText(t); },
      onEnd: failure => {
        if (session.current === s) { session.current = undefined; setPhase('ready'); }
        if (failure) cb.current.onFailure(failure);
      },
    });
    session.current = s;
  };
  useEffect(() => () => { session.current?.stop(); session.current = undefined; }, []);

  return { state: Rec ? phase : 'unsupported', start, stop };
}
