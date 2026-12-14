import type { Availability, Recognizer } from './dictation';

type Opts = { langs: string[]; processLocally: boolean };
const install = async (_o: Opts): Promise<boolean> => {
  FakeRecognizer.installs++;
  FakeRecognizer.availability = 'available';
  return true;
};

/** Stands in for the browser's SpeechRecognition in tests. */
export class FakeRecognizer implements Recognizer {
  static availability: Availability = 'available';
  static installs = 0;
  static last: FakeRecognizer | undefined;
  static available = async (_o: Opts): Promise<Availability> => FakeRecognizer.availability;
  static install = install;
  static reset(): void {
    FakeRecognizer.availability = 'available';
    FakeRecognizer.installs = 0;
    FakeRecognizer.last = undefined;
    FakeRecognizer.install = install;
  }

  lang = ''; continuous = false; interimResults = false; processLocally = false;
  onresult: Recognizer['onresult'] = null;
  onerror: Recognizer['onerror'] = null;
  onend: Recognizer['onend'] = null;
  started = false; stopped = false;

  constructor() { FakeRecognizer.last = this; }
  start(): void { this.started = true; }
  stop(): void { this.stopped = true; this.onend?.(); }
  /** One recognition result per part. */
  say(...parts: string[]): void { this.onresult?.({ results: parts.map(p => [{ transcript: p }]) }); }
  fail(code: string): void { this.onerror?.({ error: code }); }
  end(): void { this.onend?.(); }
}
