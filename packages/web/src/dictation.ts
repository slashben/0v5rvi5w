/** How long Space is held before it starts dictation. */
export const HOLD_MS = 500;

export const NO_VOICE = 'Voice input needs Chrome or Edge 139 or later';

export type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

/** The part of the browser's SpeechRecognition that dictation uses. */
export interface Recognizer {
  lang: string; continuous: boolean; interimResults: boolean; processLocally: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}
export interface RecognizerClass {
  new (): Recognizer;
  available?(o: { langs: string[]; processLocally: boolean }): Promise<Availability>;
  install?(o: { langs: string[]; processLocally: boolean }): Promise<boolean>;
}

/** The browser's class, or undefined unless it has both `available` and `install` (the on-device API). */
export function browserRecognizer(w: any = globalThis): RecognizerClass | undefined {
  const C = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return C && typeof C.available === 'function' && typeof C.install === 'function' ? C : undefined;
}

export function failureText(code: string, lang: string): string {
  if (code === 'not-allowed' || code === 'service-not-allowed') {
    return "Microphone access was denied. Allow it for this page in the browser's site settings.";
  }
  if (code === 'language-not-supported') return `On-device voice input is not available for ${lang}.`;
  if (code === 'audio-capture') return 'No microphone was found.';
  return `Voice input failed: ${code}`;
}

/** Ends that are not worth a message: nothing was said, or the recogniser was stopped. */
const QUIET = new Set(['no-speech', 'aborted']);

export interface Handlers {
  /** `finishing`: the microphone is off and the last words are still being written (the Nemotron engine only). */
  onPhase(p: 'downloading' | 'listening' | 'finishing'): void;
  /** Everything recognised so far in this session, trimmed. */
  onText(spoken: string): void;
  /** Called exactly once. */
  onEnd(failure?: string): void;
}

/**
 * Recognises speech on the device until stopped or until the browser ends it. This is the only place that
 * starts a recogniser, and it never starts one without `processLocally`: with the flag off the browser may
 * send the audio to a remote service.
 */
export function listen(Rec: RecognizerClass, lang: string, h: Handlers): { stop(): void } {
  let r: Recognizer | undefined;
  let stopped = false;
  let ended = false;
  const end = (failure?: string) => { if (!ended) { ended = true; h.onEnd(failure); } };
  const opts = { langs: [lang], processLocally: true };

  void (async () => {
    let a = await Rec.available!(opts);
    if (stopped) return;
    if (a === 'downloadable' || a === 'downloading') {
      h.onPhase('downloading');
      await Rec.install!(opts);
      a = await Rec.available!(opts);
      if (stopped) return;
    }
    if (a !== 'available') return end(failureText('language-not-supported', lang));
    let error: string | undefined;
    r = new Rec();
    // Without the flag the browser may send the audio away, so a recogniser that lacks it is never started.
    if (!('processLocally' in r)) { r = undefined; return end(NO_VOICE); }
    r.lang = lang; r.continuous = true; r.interimResults = true; r.processLocally = true;
    r.onresult = e => {
      if (!ended) h.onText(Array.from(e.results, x => x[0].transcript).join('').replace(/\s+/g, ' ').trim());
    };
    r.onerror = e => { error = e.error; };
    r.onend = () => end(error === undefined || QUIET.has(error) ? undefined : failureText(error, lang));
    r.start();
    h.onPhase('listening');
  })().catch(err => end(failureText(err instanceof Error ? err.message : String(err), lang)));

  return {
    stop() {
      stopped = true;
      if (r) r.stop(); else end();
    },
  };
}

/**
 * `base` with `spoken` in place of [start, end). A space is added on a side only when that side has text and no
 * whitespace at the join. Nothing spoken leaves `base` as it is.
 */
export function splice(base: string, start: number, end: number, spoken: string): string {
  if (!spoken) return base;
  const before = base.slice(0, start);
  const after = base.slice(end);
  return before + (before && !/\s$/.test(before) ? ' ' : '') + spoken + (after && !/^\s/.test(after) ? ' ' : '') + after;
}
