import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { MODELS, isDir } from './launch.js';

/** A model ID as Claude Code records it; transcripts also hold non-model values such as `<synthetic>`. */
export const RECORDED_MODEL = /^claude-[a-z0-9.-]+$/;
/** Bytes read from each end of a transcript. Some transcripts are tens of MB; nothing more is ever read. */
export const CHUNK = 65536;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL = /[\x00-\x1f\x7f]/g;
const MAX_LABEL = 200;
const MAX_PROMPT = 300;

/** Claude Code's project folder name for a launch folder: every non-alphanumeric character becomes `-` (lossy). */
export const encodeFolder = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');

function records(lines: string[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      const j: unknown = JSON.parse(l);
      if (j && typeof j === 'object' && !Array.isArray(j)) out.push(j as Record<string, unknown>);
    } catch { /* not a whole JSON line */ }
  }
  return out;
}

/** The session's launch folder: the first `cwd`, when it is absolute and encodes to the transcript's folder name. */
export function parseHead(text: string, folder: string): string | undefined {
  const lines = text.split('\n');
  lines.pop(); // the last line may be cut by the chunk end (or is the empty rest after the final newline)
  for (const r of records(lines)) {
    if (typeof r.cwd !== 'string') continue;
    return isAbsolute(r.cwd) && encodeFolder(r.cwd) === folder ? r.cwd : undefined;
  }
  return undefined;
}

/** The last `/rename` name, auto title, last prompt and real model in a tail chunk. */
export function parseTail(text: string, partialFirst: boolean): { name?: string; title?: string; lastPrompt?: string; model?: string } {
  const lines = text.split('\n');
  if (partialFirst) lines.shift();
  const out: { name?: string; title?: string; lastPrompt?: string; model?: string } = {};
  for (const r of records(lines)) {
    if (r.type === 'custom-title' && typeof r.customTitle === 'string') out.name = r.customTitle;
    else if (r.type === 'ai-title' && typeof r.aiTitle === 'string') out.title = r.aiTitle;
    else if (r.type === 'last-prompt' && typeof r.lastPrompt === 'string') out.lastPrompt = r.lastPrompt;
    else if (r.type === 'assistant') {
      const m = (r.message as { model?: unknown } | null | undefined)?.model;
      if (typeof m === 'string' && RECORDED_MODEL.test(m)) out.model = m;
    }
  }
  return out;
}

export interface HistoryEntry {
  sessionId: string; configDir: string; cwd: string;
  name?: string; title?: string; lastPrompt: string; model?: string; lastActive: number;
}
export interface ResumeRow {
  sessionId: string; configDir: string; name?: string; title?: string; lastPrompt: string; model?: string; lastActive: number;
}
export interface ResumeWorkspace { cwd: string; lastActive: number; sessions: ResumeRow[] }
export interface ResumeList { workspaces: ResumeWorkspace[]; models: string[]; home: string }
/** One session of the restore list, joined with the scan; `reason` only when it cannot be resumed. */
export interface RestoreRow {
  sessionId: string; restorable: boolean; reason?: string;
  cwd?: string; configDir?: string; name?: string; title?: string; lastPrompt?: string; lastActive?: number;
}
export interface RestoreView { sessions: RestoreRow[]; home: string }
export type ResumeTarget = { ok: true; entry: HistoryEntry } | { ok: false; reason: string };

export interface HistoryDeps {
  /** Throws when the folder is missing or unreadable. */
  readdir(p: string): string[];
  stat(p: string): { size: number; mtimeMs: number; isFile: boolean } | undefined;
  /** UTF-8 text of the byte range; undefined when the file cannot be read. */
  read(p: string, start: number, length: number): string | undefined;
  isDir(p: string): 'dir' | 'file' | 'missing';
}

interface Cached { size: number; mtimeMs: number; entry: HistoryEntry | undefined }

const clip = (s: string, n: number): string => s.replace(CONTROL, '').slice(0, n);

/** Closed sessions from the transcripts in each config folder, read on demand and cached per file by size and mtime. */
export class History {
  private cache = new Map<string, Cached>();
  /** `configDirs` is asked on each scan: the Settings tab can change the folders while the service runs. */
  constructor(private configDirs: () => string[], private home: string, private deps: HistoryDeps) {}

  scan(): HistoryEntry[] {
    const next = new Map<string, Cached>();
    for (const configDir of this.configDirs()) {
      const root = join(configDir, 'projects');
      let folders: string[];
      try { folders = this.deps.readdir(root); } catch { continue; }
      for (const folder of folders) {
        let names: string[];
        try { names = this.deps.readdir(join(root, folder)); } catch { continue; }
        for (const name of names) {
          if (!name.endsWith('.jsonl') || !UUID.test(name.slice(0, -6))) continue;
          const path = join(root, folder, name);
          const st = this.deps.stat(path);
          if (!st?.isFile) continue;
          const old = this.cache.get(path);
          const c = old && old.size === st.size && old.mtimeMs === st.mtimeMs
            ? old
            : { size: st.size, mtimeMs: st.mtimeMs, entry: this.read(path, configDir, folder, name.slice(0, -6), st) };
          next.set(path, c);
        }
      }
    }
    this.cache = next;
    return [...next.values()].flatMap(c => (c.entry ? [c.entry] : []));
  }

  private read(path: string, configDir: string, folder: string, sessionId: string, st: { size: number; mtimeMs: number }): HistoryEntry | undefined {
    const whole = st.size <= 2 * CHUNK;
    const head = this.deps.read(path, 0, whole ? st.size : CHUNK);
    if (head === undefined) return undefined;
    const tail = whole ? head : this.deps.read(path, st.size - CHUNK, CHUNK);
    if (tail === undefined) return undefined;
    // A whole file's last line is complete when it ends in a newline; parseHead drops it either way, which only matters for a one-line file.
    const cwd = parseHead(whole ? head + '\n' : head, folder);
    if (!cwd) return undefined;
    const t = parseTail(tail, !whole);
    if (t.lastPrompt === undefined) return undefined;
    return {
      sessionId, configDir, cwd,
      ...(t.name !== undefined ? { name: t.name } : {}), ...(t.title !== undefined ? { title: t.title } : {}),
      lastPrompt: t.lastPrompt, ...(t.model ? { model: t.model } : {}), lastActive: st.mtimeMs,
    };
  }

  list(running: Set<string>): ResumeList {
    const by = new Map<string, ResumeWorkspace>();
    const live = this.scan().filter(e => !running.has(e.sessionId) && this.deps.isDir(e.cwd) === 'dir');
    for (const e of live.sort((a, b) => b.lastActive - a.lastActive)) {
      let w = by.get(e.cwd);
      if (!w) { w = { cwd: e.cwd, lastActive: e.lastActive, sessions: [] }; by.set(e.cwd, w); }
      w.sessions.push({
        sessionId: e.sessionId, configDir: e.configDir,
        ...(e.name !== undefined ? { name: clip(e.name, MAX_LABEL) } : {}),
        ...(e.title !== undefined ? { title: clip(e.title, MAX_LABEL) } : {}),
        lastPrompt: clip(e.lastPrompt, MAX_PROMPT), ...(e.model ? { model: e.model } : {}), lastActive: e.lastActive,
      });
    }
    return { workspaces: [...by.values()], models: [...MODELS], home: this.home };
  }

  /** The restore list's sessions that are not running, restorable first, then newest activity first. */
  restoreRows(sessionIds: string[], running: Set<string>): RestoreView {
    const byId = new Map(this.scan().map(e => [e.sessionId, e]));
    const rows: RestoreRow[] = [];
    for (const sessionId of sessionIds) {
      if (running.has(sessionId)) continue;
      const e = byId.get(sessionId);
      if (!e) { rows.push({ sessionId, restorable: false, reason: 'session not found' }); continue; }
      const restorable = this.deps.isDir(e.cwd) === 'dir';
      rows.push({
        sessionId, restorable, ...(restorable ? {} : { reason: 'folder not found' }),
        cwd: e.cwd, configDir: e.configDir,
        ...(e.name !== undefined ? { name: clip(e.name, MAX_LABEL) } : {}),
        ...(e.title !== undefined ? { title: clip(e.title, MAX_LABEL) } : {}),
        lastPrompt: clip(e.lastPrompt, MAX_PROMPT), lastActive: e.lastActive,
      });
    }
    rows.sort((a, b) => Number(b.restorable) - Number(a.restorable) || (b.lastActive ?? -1) - (a.lastActive ?? -1));
    return { sessions: rows, home: this.home };
  }

  find(sessionId: unknown, running: Set<string>): ResumeTarget {
    const e = typeof sessionId === 'string' ? this.scan().find(x => x.sessionId === sessionId) : undefined;
    if (!e) return { ok: false, reason: 'session not found' };
    if (running.has(e.sessionId)) return { ok: false, reason: 'session is already running' };
    if (this.deps.isDir(e.cwd) !== 'dir') return { ok: false, reason: 'folder not found' };
    return { ok: true, entry: e };
  }
}

export const realHistoryDeps: HistoryDeps = {
  readdir: p => readdirSync(p),
  stat: p => {
    try { const s = statSync(p); return { size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile() }; } catch { return undefined; }
  },
  read: (p, start, length) => {
    let fd: number | undefined;
    try {
      fd = openSync(p, 'r');
      const buf = Buffer.alloc(length);
      const n = readSync(fd, buf, 0, length, start);
      return buf.subarray(0, n).toString('utf8');
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ }
    }
  },
  isDir,
};
