import type { VoiceEngine } from '@0v5rvi5w/service/voice';

/**
 * The engine a page dictates with: the saved one when it can run here, otherwise the other one when that can
 * (`fallback`), otherwise none.
 */
export function pickEngine(saved: VoiceEngine, can: { browser: boolean; nemotron: boolean }): { engine?: VoiceEngine; fallback: boolean } {
  const other: VoiceEngine = saved === 'browser' ? 'nemotron' : 'browser';
  if (can[saved]) return { engine: saved, fallback: false };
  if (can[other]) return { engine: other, fallback: true };
  return { fallback: false };
}
