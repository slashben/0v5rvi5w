import { openMic, type Capture, type Open } from './capture';
import { failureText, type Handlers } from './dictation';

/** How long the service may say nothing after the end was asked for. */
const QUIET_MS = 15000;

const streamUrl = (): string => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/voice/stream`;

function micFailure(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return failureText('not-allowed', '');
  if (name === 'NotFoundError' || name === 'NotReadableError' || name === 'OverconstrainedError') return failureText('audio-capture', '');
  return failureText(name || String(err), '');
}

/**
 * Dictation through the service's Nemotron engine, with the contract of `listen` in dictation.ts: the text so
 * far as it grows, and exactly one end. `stop()` lets the service finish the words already spoken; `cancel()`
 * drops them.
 */
export function listenNemotron(
  h: Handlers,
  deps: { open?: Open; socket?: (url: string) => WebSocket; url?: string; quietMs?: number } = {},
): { stop(): void; cancel(): void } {
  const ws = (deps.socket ?? (u => new WebSocket(u)))(deps.url ?? streamUrl());
  ws.binaryType = 'arraybuffer';
  let capture: Capture | undefined;
  let held: Array<ArrayBuffer | 'end'> = [];
  let opened = false;
  let finishing = false;
  let ended = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;

  const end = (failure?: string): void => {
    if (ended) return;
    ended = true;
    clearTimeout(quiet);
    capture?.stop(); capture = undefined;
    ws.close();
    h.onEnd(failure);
  };
  const wait = (): void => {
    clearTimeout(quiet);
    quiet = setTimeout(() => end('Nemotron stopped answering'), deps.quietMs ?? QUIET_MS);
  };
  const say = (m: ArrayBuffer | 'end'): void => { if (opened) ws.send(m); else held.push(m); };

  ws.onopen = () => { opened = true; for (const m of held) ws.send(m); held = []; };
  ws.onmessage = e => {
    if (ended) return;
    let m: { partial?: unknown; final?: unknown; failure?: unknown };
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (finishing) wait();
    if (typeof m.partial === 'string') h.onText(m.partial);
    else if (typeof m.final === 'string') { h.onText(m.final); end(); }
    else if (typeof m.failure === 'string') end(m.failure);
  };
  ws.onerror = () => { if (!opened) end('Voice input failed: the service did not answer'); };
  // The service says its last word before it closes; a close with none is an end with nothing to add.
  ws.onclose = () => end();

  (deps.open ?? openMic)(f => {
    if (ended || finishing) return;
    // The frame is handed over as it is: the capture makes a new one each time.
    say(f.buffer as ArrayBuffer);
  }).then(c => {
    if (ended || finishing) { c.stop(); return; }
    capture = c;
    h.onPhase('listening');
  }, err => end(micFailure(err)));

  return {
    stop() {
      if (ended || finishing) return;
      finishing = true;
      capture?.stop(); capture = undefined;
      say('end');
      h.onPhase('finishing');
      wait();
    },
    cancel: () => end(),
  };
}
