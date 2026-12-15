import { useEffect, useState } from 'preact/hooks';
import type { VoiceEngine, VoiceResult, VoiceView } from '@0v5rvi5w/service/voice';

/** The saved dictation engine and the state of the optional one; undefined when the service cannot be asked. */
export async function fetchVoice(): Promise<VoiceView | undefined> {
  try {
    const r = await fetch('/api/voice', { headers: { 'X-0v5rvi5w': '1' } });
    if (!r.ok) return undefined;
    const v = (await r.json()) as VoiceView;
    return v && typeof v.engine === 'string' && v.nemotron && typeof v.nemotron.state === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

async function post(what: string, body: unknown): Promise<VoiceResult> {
  try {
    const r = await fetch(`/api/voice/${what}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-0v5rvi5w': '1' }, body: JSON.stringify(body),
    });
    if (r.status === 200) return (await r.json()) as VoiceResult;
    return { ok: false, reason: 'The request was refused' };
  } catch {
    return { ok: false, reason: 'Service unreachable' };
  }
}
export const setVoiceEngine = (engine: VoiceEngine): Promise<VoiceResult> => post('engine', { engine });
export const addNemotron = (): Promise<VoiceResult> => post('add', {});
export const cancelNemotron = (): Promise<VoiceResult> => post('cancel', {});
export const removeNemotron = (): Promise<VoiceResult> => post('remove', {});

// One copy for the page: the Settings tab changes it and every prompt box reads it.
// undefined: not asked yet; null: the service could not be asked.
let current: VoiceView | null | undefined;
let asking: Promise<void> | undefined;
const listeners = new Set<() => void>();
const tell = (): void => { for (const l of [...listeners]) l(); };

let poll: ReturnType<typeof setTimeout> | undefined;
export function setVoice(v: VoiceView | null): void {
  current = v;
  // The service does the adding; the page looks again each second until it is over, whichever tab is showing.
  clearTimeout(poll);
  poll = v?.nemotron.state === 'adding' ? setTimeout(() => { void refreshVoice(); }, 1000) : undefined;
  tell();
}
export const currentVoice = (): VoiceView | null | undefined => current;
export function refreshVoice(): Promise<void> {
  asking ??= fetchVoice().then(v => { asking = undefined; setVoice(v ?? null); });
  return asking;
}
/** The voice state, asked for on first use and shared by every caller. */
export function useVoice(): VoiceView | null | undefined {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = (): void => tick(n => n + 1);
    listeners.add(l);
    if (current === undefined) void refreshVoice();
    return () => { listeners.delete(l); };
  }, []);
  return current;
}
export function resetVoiceForTests(): void { current = undefined; asking = undefined; listeners.clear(); clearTimeout(poll); poll = undefined; }
