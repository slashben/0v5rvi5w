import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Persisted map of sessionId → time the user last saw its finished turn. */
export class SeenFile {
  readonly firstRun: boolean;
  private map: Record<string, number> = {};

  constructor(private path: string) {
    let first = true;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw)) if (typeof v === 'number') this.map[k] = v;
        first = false;
      }
    } catch { /* missing or corrupt: first run */ }
    this.firstRun = first;
  }

  get(sessionId: string): number | undefined {
    return Object.hasOwn(this.map, sessionId) ? this.map[sessionId] : undefined;
  }

  set(sessionId: string, at: number): void {
    this.map[sessionId] = at;
    this.flush();
  }

  /** Writes the map (mode 0600), creating the file if it does not exist yet. */
  flush(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.map), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.path);
    } catch { /* persistence is best-effort */ }
  }
}
