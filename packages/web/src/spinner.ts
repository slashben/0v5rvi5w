const GLYPHS = ['·', '✢', '✳', '✶', '✻', '✽'];
const PERIOD = GLYPHS.length * 2 - 2;

/** The glyph at animation step `step`: through the glyphs and back, like Claude Code's own spinner. */
export function glyphAt(step: number): string {
  const i = step % PERIOD;
  return GLYPHS[i < GLYPHS.length ? i : PERIOD - i]!;
}

export const STATIC_GLYPH = '✻';

const pad = (n: number) => String(n).padStart(2, '0');

/** `12s`, `1m 05s`, `1h 02m`. */
export function elapsed(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${pad(Math.floor(s / 60) % 60)}m`;
}
