import { statSync } from 'node:fs';
import { basename } from 'node:path';
import {
  columnOf, heldByBackground, holdLine, initial, lastAssistantText, lastModel, lastToolSummary, reduce,
  type AskView, type BgKind, type Column, type ControlHint, type ControlRoute, type Ev, type HookPayload, type PanelItem, type State, type Tracked,
} from '@0v5rvi5w/core';
import { ColorMap, type WorkspaceColor } from './colors.js';
import { transcriptPathFor, type RegistryEntry } from './registry.js';
import type { SeenFile } from './seen.js';
import { tailItems } from './tail.js';
import { endedIds, mtimeOf, readAppended, sizeOf } from './bgwatch.js';

/** A running background task, as the dashboard shows it. */
export interface BgTaskView {
  id: string; kind: BgKind; label: string; agentType?: string; startedAt: number;
  /** Agents: what the agent is doing now. */
  activity?: string;
}
export interface SessionView {
  key: string;
  name: string; cwd: string; folder: string; kind: string;
  state: State; column: Column; hooked: boolean;
  line: string;
  blockedKind?: 'permission' | 'question';
  since: number;
  stateSince: number;
  rev: number;
  control: ControlRoute;
  /** Present when the service knows why there is no control route. */
  controlHint?: ControlHint;
  /** With a hint: the command that fixes it on the service's platform. */
  controlFix?: string;
  asks: AskView[];
  /** A pending request waits for an answer: held asks, or blocked with no panel answer since the block. Gates interrupt only; prompts wait for any block. */
  awaitingAnswer: boolean;
  /** Raw model ID of the main session; absent until a source has one. */
  model?: string;
  /** Workspace color index (--ws-N); unique per workspace while the palette lasts. */
  color: number;
  /** Set when another workspace on the board has the same color. */
  colorShared?: true;
  /** claude.ai link while Remote Control is on; the registry cannot tell whether it is reconnecting. */
  remoteUrl?: string;
  /** Background work the session launched that is still running; empty when none. */
  background: BgTaskView[];
  /** The turn is over but background agents still run: shown in Working, since the session will wake up by itself. */
  held: boolean;
}
export interface StoreDeps { scan(): RegistryEntry[]; seen: SeenFile; now(): number; tail?: typeof tailItems;
  asks?: (key: string) => AskView[]; control?: (entry: RegistryEntry) => ControlRoute;
  controlHint?: (entry: RegistryEntry) => ControlHint | undefined;
  controlFix?: (hint: ControlHint) => string | undefined;
  /** Time of the last successful panel answer for a session. */
  answeredAt?: (key: string) => number | undefined;
  /** Workspace color assignment; in-memory when absent. */
  colors?: ColorMap }

interface Rec {
  entry: RegistryEntry;
  tracked: Tracked;
  path?: string;
  cache?: { path: string; mtime: number; items: PanelItem[] };
  /** Set while the session has background tasks: where the transcript was read up to, and each agent's output-file time. */
  bg?: { offset: number; mtimes: Map<string, number> };
}

const THINKING = 'Thinking…';
/** A launch hook older than this when it is applied did not arrive live. */
const LATE_LAUNCH_MS = 5000;
/** How long a SessionStart for a session not yet in the registry is kept. */
const EARLY_START_MS = 60_000;
const MAX_EARLY_STARTS = 50;

export class Store {
  private recs = new Map<string, Rec>();
  /** SessionStart hooks that arrived before Claude Code wrote the session's registry file. */
  private early: { p: HookPayload; at: number; pid?: number }[] = [];
  private listeners = new Set<() => void>();
  private signature = '[]';
  private tail: typeof tailItems;
  private colors: ColorMap;
  /** One-shot: the first-run baseline covers only the first sweep after construction. */
  private baseline: boolean;

  constructor(private deps: StoreDeps) {
    this.tail = deps.tail ?? tailItems;
    this.colors = deps.colors ?? new ColorMap();
    this.baseline = deps.seen.firstRun;
  }

  refresh(): void {
    const at = this.deps.now();
    const live = new Map<string, RegistryEntry>();
    for (const e of this.deps.scan()) live.set(String(e.pid), e);
    for (const key of [...this.recs.keys()]) if (!live.has(key)) this.recs.delete(key);
    for (const [key, e] of live) {
      const rec = this.recs.get(key);
      if (!rec) {
        try { this.add(key, e, at); } catch (err) {
          this.recs.delete(key);
          console.error(`failed to add session ${key}:`, err);
        }
        continue;
      }
      const changed = rec.entry.status !== e.status || rec.entry.statusUpdatedAt !== e.statusUpdatedAt;
      if (rec.entry.sessionId !== e.sessionId) { rec.path = undefined; rec.cache = undefined; rec.bg = undefined; }
      rec.entry = e;
      this.watchBg(rec, at);
      rec.tracked = reduce(rec.tracked, changed ? this.registryEv(e, at) : { t: 'tick', at });
      if (changed && e.status === 'idle') this.readModel(rec); // turn end for sessions without hooks
    }
    if (this.baseline) this.deps.seen.flush(); // a first run with no sessions must still end the first run
    this.baseline = false;
    this.notify();
  }

  /** Applies a hook event; `pid` is the nearest `claude` process above the hook, used when session_id is unknown. */
  hook(p: HookPayload, at: number, pid?: number): boolean {
    const m = this.find(p.session_id, pid);
    if (!m) {
      if (p.hook_event_name === 'SessionStart') {
        this.early.push({ p, at, pid });
        if (this.early.length > MAX_EARLY_STARTS) this.early.shift();
      }
      return false;
    }
    const { key, rec, bySession } = m;
    if (p.hook_event_name === 'SessionEnd') {
      // A pid match is only a guess; only an end matched by session_id removes the box (the scan drops dead ones).
      if (!bySession) return false;
      this.recs.delete(key);
    } else {
      if (typeof p.transcript_path === 'string' && p.transcript_path && p.transcript_path !== rec.path) {
        rec.path = p.transcript_path; rec.cache = undefined;
      }
      rec.tracked = reduce(rec.tracked, { t: 'hook', at, p });
      this.syncBg(rec);
      if (p.hook_event_name === 'Stop' || p.hook_event_name === 'StopFailure') this.readModel(rec);
    }
    this.notify();
    return true;
  }

  /** Key of the session a hook belongs to, with the same refresh-and-retry and pid fallback as hook(). */
  /** Registry session IDs of the tracked (running) sessions. */
  sessionIds(): string[] { return [...this.recs.values()].map(r => r.entry.sessionId); }

  resolveKey(sessionId: string, pid?: number): string | undefined {
    return this.find(sessionId, pid)?.key;
  }

  /** Keys of live sessions. */
  keys(): Set<string> {
    return new Set(this.recs.keys());
  }

  /** Re-publishes views if they changed (called when asks or routes change). */
  touch(): void {
    this.notify();
  }

  private find(sessionId: string, pid?: number): { key: string; rec: Rec; bySession: boolean } | undefined {
    let m = this.match(sessionId, pid);
    if (!m) {
      // The session may have started since the last scan.
      this.refresh();
      m = this.match(sessionId, pid);
    }
    return m;
  }

  private match(sessionId: string, pid?: number): { key: string; rec: Rec; bySession: boolean } | undefined {
    for (const [key, rec] of this.recs) if (rec.entry.sessionId === sessionId) return { key, rec, bySession: true };
    const rec = pid === undefined ? undefined : this.recs.get(String(pid));
    return rec ? { key: String(pid), rec, bySession: false } : undefined;
  }

  markSeen(key: string): void {
    const rec = this.recs.get(key);
    if (!rec) return;
    const at = this.deps.now();
    rec.tracked = reduce(rec.tracked, { t: 'seen', at });
    this.deps.seen.set(rec.entry.sessionId, rec.tracked.lastTurnEndedAt ?? at);
    this.notify();
  }

  views(): SessionView[] {
    const colors = this.colors.assign([...this.recs.values()].map(r => r.entry.cwd), this.deps.now());
    return [...this.recs].map(([key, r]) => this.view(key, r, colors.get(r.entry.cwd)!));
  }

  entry(key: string): (RegistryEntry & { transcriptPath?: string }) | undefined {
    const rec = this.recs.get(key);
    return rec ? { ...rec.entry, transcriptPath: this.pathOf(rec) } : undefined;
  }

  transcript(key: string): PanelItem[] {
    const rec = this.recs.get(key);
    return rec ? this.itemsOf(rec) : [];
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private registryEv(e: RegistryEntry, at: number): Ev {
    return { t: 'registry', at, status: e.status, since: e.statusUpdatedAt, waitingFor: e.waitingFor };
  }

  private add(key: string, e: RegistryEntry, at: number): void {
    const rec: Rec = { entry: e, tracked: initial(at) };
    this.recs.set(key, rec);
    const { seen } = this.deps;
    if (e.status === 'idle') {
      const last = lastAssistantText(this.itemsOf(rec));
      rec.tracked.lastTurnEndedAt = last?.at;
      rec.tracked.lastMessage = last?.text;
    }
    rec.tracked.seenAt = seen.get(e.sessionId);
    if (this.baseline) {
      rec.tracked.seenAt = rec.tracked.lastTurnEndedAt;
      seen.set(e.sessionId, rec.tracked.lastTurnEndedAt ?? at);
    }
    rec.tracked = reduce(rec.tracked, this.registryEv(e, at));
    this.applyEarlyStart(rec, at);
    this.readModel(rec);
  }

  /** Without this a new session shows as untracked until its first prompt: its start hook came before its registry file. */
  private applyEarlyStart(rec: Rec, now: number): void {
    this.early = this.early.filter(x => now - x.at <= EARLY_START_MS);
    const { sessionId, pid } = rec.entry;
    const i = this.early.findIndex(x => x.p.session_id === sessionId);
    const j = i >= 0 ? i : this.early.findIndex(x => x.pid === pid);
    if (j < 0) return;
    const [{ p, at }] = this.early.splice(j, 1);
    if (typeof p.transcript_path === 'string' && p.transcript_path) rec.path = p.transcript_path;
    rec.tracked = reduce(rec.tracked, { t: 'hook', at, p });
  }

  /** Starts or stops watching for the session's background tasks; a new watch reads the transcript from its current end. */
  private syncBg(rec: Rec): void {
    if (!rec.tracked.background) { rec.bg = undefined; return; }
    if (rec.bg) return;
    const path = this.pathOf(rec);
    // A launch applied late (replayed from the spool after the service was down) may already have its end in
    // the transcript: read it all. Re-reading is safe, since ends of unknown tasks are ignored.
    const late = rec.tracked.background.some(t => this.deps.now() - t.startedAt > LATE_LAUNCH_MS);
    rec.bg = { offset: path && !late ? sizeOf(path) : 0, mtimes: new Map() };
  }

  /**
   * Feeds the reducer what hooks do not report about background tasks: ends recorded in the transcript
   * (for agents the only place) and output-file writes, which show an otherwise silent agent is alive.
   */
  private watchBg(rec: Rec, at: number): void {
    this.syncBg(rec);
    const { bg } = rec;
    if (!bg) return;
    const path = this.pathOf(rec);
    if (path) {
      const read = readAppended(path, bg.offset);
      bg.offset = read.offset;
      const ids = endedIds(read.lines);
      if (ids.length) rec.tracked = reduce(rec.tracked, { t: 'bg-ended', at, ids });
    }
    const alive: string[] = [];
    for (const t of rec.tracked.background ?? []) {
      if (!t.outputFile) continue;
      const mtime = mtimeOf(t.outputFile);
      const before = bg.mtimes.get(t.id);
      bg.mtimes.set(t.id, mtime);
      if (before !== undefined && mtime !== before) alive.push(t.id);
    }
    if (alive.length) rec.tracked = reduce(rec.tracked, { t: 'bg-alive', at, ids: alive });
  }

  /** Takes the model from the transcript; a transcript without one leaves the known model alone. */
  private readModel(rec: Rec): void {
    const last = lastModel(this.itemsOf(rec));
    if (last && last.model !== rec.tracked.model) rec.tracked = reduce(rec.tracked, { t: 'model', at: last.at, model: last.model });
  }

  private notify(): void {
    const sig = JSON.stringify(this.views());
    if (sig === this.signature) return;
    this.signature = sig;
    for (const fn of [...this.listeners]) fn();
  }

  private pathOf(rec: Rec): string | undefined {
    return rec.path ??= transcriptPathFor(rec.entry);
  }

  private mtimeOf(path: string | undefined): number {
    if (!path) return 0;
    try { return statSync(path).mtimeMs; } catch { return 0; }
  }

  private itemsOf(rec: Rec): PanelItem[] {
    const path = this.pathOf(rec);
    if (!path) return [];
    const mtime = this.mtimeOf(path);
    if (mtime === 0) return this.tail(path);
    if (rec.cache?.path === path && rec.cache.mtime === mtime) return rec.cache.items;
    const items = this.tail(path);
    rec.cache = { path, mtime, items };
    return items;
  }

  private view(key: string, rec: Rec, wc: WorkspaceColor): SessionView {
    const { entry: e, tracked: t } = rec;
    const folder = basename(e.cwd);
    const asks = this.deps.asks?.(key) ?? [];
    const answered = this.deps.answeredAt?.(key);
    let line = '';
    let since = t.lastTurnEndedAt ?? 0;
    if (t.state === 'working') {
      line = t.hooked ? (t.activity ?? THINKING) : (lastToolSummary(this.itemsOf(rec)) ?? THINKING);
      since = t.turnStartedAt ?? t.stateSince;
    } else if (t.state === 'blocked') {
      line = t.blocked?.text ?? '';
      since = t.stateSince;
    } else if (t.state === 'done-unseen') {
      line = t.lastMessage ?? '';
    }
    const held = heldByBackground(t);
    if (held) {
      line = holdLine(t.background ?? []);
      since = t.lastTurnEndedAt ?? t.stateSince;
    }
    const hint = this.deps.controlHint?.(e);
    const fix = hint ? this.deps.controlFix?.(hint) : undefined;
    return {
      key, name: e.name || folder, cwd: e.cwd, folder, kind: e.kind,
      state: t.state, column: held ? 'working' : columnOf(t.state), hooked: t.hooked,
      line, blockedKind: t.state === 'blocked' ? t.blocked?.kind : undefined,
      since, stateSince: t.stateSince, rev: this.mtimeOf(this.pathOf(rec)),
      control: this.deps.control?.(e) ?? 'none', asks,
      ...(hint ? { controlHint: hint } : {}), ...(fix ? { controlFix: fix } : {}),
      ...(t.model ? { model: t.model } : {}),
      color: wc.color, ...(wc.shared ? { colorShared: true as const } : {}),
      ...(e.bridgeSessionId ? { remoteUrl: `https://claude.ai/code/${e.bridgeSessionId}` } : {}),
      background: (t.background ?? []).map(({ id, kind, label, agentType, startedAt, activity }) => ({
        id, kind, label, ...(agentType ? { agentType } : {}), startedAt, ...(activity ? { activity } : {}),
      })),
      held,
      awaitingAnswer: asks.length > 0 || (t.state === 'blocked' && !(answered !== undefined && answered >= t.stateSince)),
    };
  }
}
