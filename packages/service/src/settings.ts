import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Check } from './checks.js';
import { configFile, expand, loadConfig, type Config } from './config.js';
import { writeAtomic } from './install/servicemanager.js';

/** The config file's settings as the Settings tab shows and sends them. An empty `defaultWorkspace` means not set. */
export interface SettingsValues { defaultWorkspace: string; configDirs: string[]; port: number }
/** Something that is saved but not in effect yet, and what applies it. `dir` is a config folder as shown; without it a `configDirs` note is about the whole list. */
export interface SettingsNote { field: 'port' | 'configDirs' | 'defaultWorkspace'; dir?: string; text: string }
export interface SettingsView { values: SettingsValues; runningPort: number; notes: SettingsNote[] }
export type SettingsField = 'port' | 'configDirs' | 'defaultWorkspace' | 'file';
export type SaveResult =
  | { ok: true; view: SettingsView }
  | { ok: false; field: SettingsField; reason: string; dir?: string };

export interface SettingsDeps {
  env: NodeJS.ProcessEnv; home: string;
  /** The service's live configuration; `save` replaces its configDirs and defaultWorkspace. */
  running: Config;
  isDir: (path: string) => boolean;
  /** The hooks check of `doctor`, per config folder. */
  hooks: (saved: Config) => Check[];
  /** The hook scripts check of `doctor`, for a port. */
  hookScripts: (port: number) => Check;
  onApplied?: () => void;
}

const INSTALL = '0v5rvi5w install';
const NO_FOLDER = 'not an existing folder';
const RESTART = 'changed in the file: restart the service to apply';
/** One name per folder, whatever link or spelling reached it. */
const identity = (full: string): string => { try { return realpathSync(full); } catch { return resolve(full); } };
const trim = (p: string): string => p.replace(/\/+$/, '') || (p.startsWith('/') ? '/' : p);

/** Reads and saves the config file for the Settings tab, and says what `install` still has to apply. */
export class Settings {
  constructor(private deps: SettingsDeps) {}

  private show(dir: string): string {
    const { home } = this.deps;
    return dir === home ? '~' : dir.startsWith(home + '/') ? '~' + dir.slice(home.length) : dir;
  }

  view(): SettingsView {
    const { env, home, running } = this.deps;
    const saved = loadConfig(env, home);
    const notes: SettingsNote[] = [];
    for (const c of this.deps.hooks(saved)) {
      if (c.status !== 'fail' || !c.id.startsWith('hooks:')) continue;
      notes.push({
        field: 'configDirs', dir: this.show(c.id.slice('hooks:'.length)),
        text: c.fix === INSTALL ? `hooks missing: run \`${INSTALL}\`` : c.text,
      });
    }
    // The file was edited by hand since the service read it: nothing here applies that.
    const live = running.configDirs.map(trim);
    const want = saved.configDirs.map(trim);
    if (live.length !== want.length || live.some((d, i) => d !== want[i])) notes.push({ field: 'configDirs', text: RESTART });
    if ((running.defaultWorkspace ?? '') !== (saved.defaultWorkspace ?? '')) notes.push({ field: 'defaultWorkspace', text: RESTART });
    if (saved.port !== running.port) notes.push({ field: 'port', text: `running on ${running.port}: run \`${INSTALL}\` to apply` });
    else if (this.deps.hookScripts(saved.port).status !== 'ok') notes.push({ field: 'port', text: `hook scripts are out of date: run \`${INSTALL}\`` });
    return {
      values: {
        defaultWorkspace: saved.defaultWorkspace ? this.show(saved.defaultWorkspace) : '',
        configDirs: saved.configDirs.map(d => this.show(d)),
        port: saved.port,
      },
      runningPort: running.port, notes,
    };
  }

  save(body: unknown): SaveResult {
    const { env, home, running, isDir } = this.deps;
    const b = body as { port?: unknown; configDirs?: unknown; defaultWorkspace?: unknown } | null | undefined;
    if (!b || typeof b !== 'object' || !Array.isArray(b.configDirs) || !b.configDirs.every(d => typeof d === 'string')
      || typeof b.defaultWorkspace !== 'string') {
      return { ok: false, field: 'file', reason: 'the settings were not understood' };
    }
    const port = b.port;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, field: 'port', reason: 'port must be a whole number from 1 to 65535' };
    }
    const typed = b.configDirs as string[];
    if (typed.length === 0) return { ok: false, field: 'configDirs', reason: 'at least one config folder is needed' };
    // Only what this save adds must exist: a default folder that was never created, or one deleted since, must not block other changes.
    const saved = loadConfig(env, home);
    const had = saved.configDirs.map(trim);
    const dirs: string[] = [];
    const seen: string[] = [];
    for (const t of typed) {
      const full = expand(trim(t.trim()), home);
      if (!full.startsWith('/') || (!had.includes(full) && !isDir(full))) return { ok: false, field: 'configDirs', dir: t, reason: NO_FOLDER };
      const id = identity(full);
      if (seen.includes(id)) return { ok: false, field: 'configDirs', dir: t, reason: 'listed twice' };
      seen.push(id);
      dirs.push(full);
    }
    const ws = trim(b.defaultWorkspace.trim());
    const wsFull = ws ? expand(ws, home) : undefined;
    if (wsFull !== undefined && (!wsFull.startsWith('/') || (wsFull !== trim(saved.defaultWorkspace ?? '') && !isDir(wsFull)))) {
      return { ok: false, field: 'defaultWorkspace', reason: NO_FOLDER };
    }

    // A config file kept elsewhere behind a link (a dotfiles folder) is written where it really is.
    let file = configFile(env, home);
    let mode: number | undefined;
    try { file = realpathSync(file); mode = statSync(file).mode & 0o777; } catch { /* no file yet */ }
    let raw: Record<string, unknown> = {};
    let text: string | undefined;
    try { text = readFileSync(file, 'utf8'); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, field: 'file', reason: `config.json could not be read (${(err as Error).message})` };
    }
    if (text !== undefined) {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { parsed = undefined; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, field: 'file', reason: 'config.json is not a JSON object; repair it by hand' };
      }
      raw = parsed as Record<string, unknown>;
    }
    const next: Record<string, unknown> = { ...raw, port, configDirs: typed.map(t => trim(t.trim())) };
    if (ws) next.defaultWorkspace = ws; else delete next.defaultWorkspace;
    try { writeAtomic(file, JSON.stringify(next, null, 2) + '\n', mode); } catch (err) {
      return { ok: false, field: 'file', reason: `config.json could not be written (${(err as Error).message})` };
    }

    running.configDirs = dirs;
    if (wsFull !== undefined) running.defaultWorkspace = wsFull; else delete running.defaultWorkspace;
    this.deps.onApplied?.();
    return { ok: true, view: this.view() };
  }
}
