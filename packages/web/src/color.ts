export const PALETTE_SIZE = 8;

/** FNV-1a over the UTF-16 code units, mod the palette size. */
export function colorIndex(cwd: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < cwd.length; i++) {
    h ^= cwd.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % PALETTE_SIZE;
}
