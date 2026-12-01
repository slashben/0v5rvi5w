import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Number of workspace colors; the web theme defines --ws-0 … --ws-15. */
export const PALETTE_SIZE = 16;
/** Workspaces remembered after they leave the board, so they get their color back. */
const MEMORY = 64;

export interface WorkspaceColor {
  color: number;
  /** Another workspace on the board has the same color: there were more workspaces than colors. */
  shared: boolean;
}

/** FNV-1a over the UTF-16 code units, mod the palette size: the first choice for a workspace never seen before. */
export function hashColor(cwd: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < cwd.length; i++) {
    h ^= cwd.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % PALETTE_SIZE;
}

interface Remembered { color: number; at: number }

/**
 * Assigns each workspace on the board its own color.
 * A workspace keeps its color while it stays on the board; a workspace that arrives takes, in order,
 * the color it had last time, its hashed color, or the lowest free color. Persisted when a path is given.
 */
export class ColorMap {
  private memory = new Map<string, Remembered>();
  private board = new Map<string, WorkspaceColor>();

  constructor(private path?: string) {
    if (!path) return;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [cwd, v] of Object.entries(raw)) {
          const { color, at } = (v ?? {}) as Partial<Remembered>;
          if (Number.isInteger(color) && color! >= 0 && color! < PALETTE_SIZE && typeof at === 'number') this.memory.set(cwd, { color: color!, at });
        }
      }
    } catch { /* missing or corrupt: start empty */ }
  }

  /** Colors for the workspaces now on the board. Cheap when the set of workspaces has not changed. */
  assign(cwds: Iterable<string>, now: number): Map<string, WorkspaceColor> {
    const live = new Set(cwds);
    if (live.size === this.board.size && [...live].every(c => this.board.has(c))) return this.board;

    const next = new Map<string, WorkspaceColor>();
    const uses = new Array<number>(PALETTE_SIZE).fill(0);
    for (const [cwd, wc] of this.board) {
      if (!live.has(cwd)) continue;
      next.set(cwd, { color: wc.color, shared: false });
      uses[wc.color]++;
    }
    // Sorted so a fresh start with several workspaces assigns the same way every time.
    for (const cwd of [...live].filter(c => !next.has(c)).sort()) {
      const prev = this.memory.get(cwd)?.color;
      const hashed = hashColor(cwd);
      let color: number;
      if (prev !== undefined && uses[prev] === 0) color = prev;
      else if (uses[hashed] === 0) color = hashed;
      else {
        color = uses.indexOf(0);
        if (color < 0) color = uses.indexOf(Math.min(...uses)); // palette exhausted: least-used color
      }
      next.set(cwd, { color, shared: false });
      uses[color]++;
    }
    for (const wc of next.values()) wc.shared = uses[wc.color] > 1;

    for (const [cwd, wc] of next) this.memory.set(cwd, { color: wc.color, at: now });
    if (this.memory.size > MEMORY) {
      const oldest = [...this.memory].filter(([c]) => !live.has(c)).sort((a, b) => a[1].at - b[1].at);
      for (const [c] of oldest.slice(0, this.memory.size - MEMORY)) this.memory.delete(c);
    }
    this.board = next;
    this.flush();
    return next;
  }

  /** Writes the remembered colors (mode 0600). Best-effort. */
  private flush(): void {
    if (!this.path) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.memory)), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.path);
    } catch { /* persistence is best-effort */ }
  }
}
