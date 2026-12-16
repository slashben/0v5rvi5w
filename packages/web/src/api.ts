import type { Answer, PanelItem } from '@0v5rvi5w/core';
import type { CommandList } from '@0v5rvi5w/service/commands';
import type { JumpResult } from '@0v5rvi5w/service/http';
import type { BrowseResult, LaunchOptions } from '@0v5rvi5w/service/launch';
import type { ResumeList, RestoreView } from '@0v5rvi5w/service/history';
import type { SaveResult, SettingsValues, SettingsView } from '@0v5rvi5w/service/settings';
import type { SessionView } from '@0v5rvi5w/service/store';
import type { DiffView, FileView, GitSummary, Resolved, TreeEntry } from '@0v5rvi5w/service/workspaces';

export function subscribe(onViews: (v: SessionView[]) => void, onStatus: (up: boolean) => void): () => void {
  const es = new EventSource('/api/events');
  es.addEventListener('sessions', e => {
    try { onViews(JSON.parse((e as MessageEvent<string>).data) as SessionView[]); onStatus(true); } catch { /* ignore bad frame */ }
  });
  es.onopen = () => onStatus(true);
  es.onerror = () => onStatus(false);
  return () => es.close();
}

const base = (key: string) => `/api/sessions/${encodeURIComponent(key)}`;

export async function fetchTranscript(key: string): Promise<PanelItem[]> {
  const r = await fetch(`${base(key)}/transcript`);
  if (!r.ok) throw new Error(`transcript ${r.status}`);
  return ((await r.json()) as { items: PanelItem[] }).items;
}

/** The session's slash commands; `available: false` when the list could not be fetched. */
export async function fetchCommands(key: string): Promise<CommandList> {
  try {
    const r = await fetch(`${base(key)}/commands`);
    if (r.ok) {
      const j = (await r.json()) as CommandList;
      if (Array.isArray(j.commands)) return { commands: j.commands, available: j.available === true };
    }
  } catch { /* fall through */ }
  return { commands: [], available: false };
}

export async function markSeen(key: string): Promise<void> {
  try { await fetch(`${base(key)}/seen`, { method: 'POST' }); } catch { /* best effort */ }
}

export async function jump(key: string): Promise<JumpResult> {
  try {
    const r = await fetch(`${base(key)}/jump`, { method: 'POST' });
    return (await r.json()) as JumpResult;
  } catch {
    return { ok: false, reason: 'service unreachable' };
  }
}

async function control(key: string, route: string, body: unknown): Promise<JumpResult> {
  let r: Response;
  try {
    r = await fetch(`${base(key)}/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-0v5rvi5w': '1' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, reason: 'service unreachable' };
  }
  try {
    if (r.status === 200) return (await r.json()) as JumpResult;
  } catch { /* fall through */ }
  return { ok: false, reason: 'request refused' };
}

export const answerAsk = (key: string, a: Answer): Promise<JumpResult> => control(key, 'answer', a);
export const sendPrompt = (key: string, text: string): Promise<JumpResult> => control(key, 'prompt', { text });
export const interrupt = (key: string): Promise<JumpResult> => control(key, 'interrupt', {});
/** Ends the session; answers only once it is gone or the attempt has failed (up to about 20 seconds). */
export const quitSession = (key: string): Promise<JumpResult> => control(key, 'quit', {});
/** Turns Remote Control on; answers once the session is connected or the attempt has failed (up to about 10 seconds). */
export const connectRemote = (key: string): Promise<JumpResult> => control(key, 'remote', {});

/** POST to a route that starts a process: the service accepts it only with these headers, from its own page. */
async function launchPost<T extends { ok: boolean }>(path: string, body: unknown, signal?: AbortSignal): Promise<T | { ok: false; reason: string }> {
  let r: Response;
  try {
    r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-0v5rvi5w': '1' },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    return { ok: false, reason: 'service unreachable' };
  }
  try {
    if (r.status === 200) return (await r.json()) as T;
  } catch { /* fall through */ }
  return { ok: false, reason: 'request refused' };
}

/** What the "New session" form offers; undefined when the service cannot be asked. */
export async function fetchLaunchOptions(): Promise<LaunchOptions | undefined> {
  try {
    const r = await fetch('/api/launch/options');
    if (!r.ok) return undefined;
    const o = (await r.json()) as LaunchOptions;
    return Array.isArray(o.configDirs) && Array.isArray(o.models) && Array.isArray(o.recent) ? o : undefined;
  } catch {
    return undefined;
  }
}

export interface LaunchRequest { configDir: string; cwd: string; model: string; name: string; extraArgs: string }
export const launchSession = (req: LaunchRequest): Promise<JumpResult> => launchPost<JumpResult>('/api/launch', req);
/**
 * Opens the desktop's folder dialog on the service's machine; resolves when the user answers it.
 * Aborting `signal` closes the request, which makes the service close the dialog.
 */
export const browseFolder = (start: string, signal?: AbortSignal): Promise<BrowseResult> =>
  launchPost<BrowseResult>('/api/launch/browse', { start }, signal);

/** Closed sessions the "Resume" dialog offers, by workspace; undefined when the service cannot be asked. */
export async function fetchResumeList(): Promise<ResumeList | undefined> {
  try {
    const r = await fetch('/api/resume/sessions');
    if (!r.ok) return undefined;
    const l = (await r.json()) as ResumeList;
    return Array.isArray(l.workspaces) && Array.isArray(l.models) ? l : undefined;
  } catch {
    return undefined;
  }
}

/** Sessions that were open before the board went empty (a restart); undefined when the service cannot be asked. */
export async function fetchRestoreList(): Promise<RestoreView | undefined> {
  try {
    const r = await fetch('/api/restore');
    if (!r.ok) return undefined;
    return (await r.json()) as RestoreView;
  } catch { return undefined; }
}
/** Takes sessions off the restore list, so the page stops offering them. */
export const forgetRestore = (sessionIds: string[]): Promise<JumpResult> => launchPost<JumpResult>('/api/restore/forget', { sessionIds });
/** Resumes a closed session in a new terminal window; the service takes its folder and config folder from its own scan. */
export const resumeSession = (req: { sessionId: string; model: string }): Promise<JumpResult> => launchPost<JumpResult>('/api/resume', req);

/** GET on a workspace route. The header marks the request as coming from the dashboard's own page. */
async function wsGet<T>(what: string, params: Record<string, string>): Promise<T | undefined> {
  try {
    const r = await fetch(`/api/workspaces/${what}?${new URLSearchParams(params).toString()}`, { headers: { 'X-0v5rvi5w': '1' } });
    if (!r.ok) return undefined;
    return (await r.json()) as T;
  } catch {
    return undefined;
  }
}

export const fetchGit = async (root: string): Promise<GitSummary> => (await wsGet<GitSummary>('git', { root })) ?? { repo: false };
export const fetchTree = (root: string, dir: string, all: boolean): Promise<{ entries: TreeEntry[]; more: number } | undefined> =>
  wsGet('tree', { root, dir, all: all ? '1' : '0' });
export const fetchFile = async (root: string, path: string): Promise<FileView> =>
  (await wsGet<FileView>('file', { root, path })) ?? { kind: 'error', reason: 'Could not read the file' };
export const fetchDiff = async (root: string, path: string): Promise<DiffView> =>
  (await wsGet<DiffView>('diff', { root, path })) ?? { kind: 'error', reason: 'Could not read the file' };

/** Which of these texts name a file or folder of the session's workspace; all null when the service cannot be asked. */
export async function resolveFiles(key: string, candidates: string[]): Promise<Resolved[]> {
  try {
    const r = await fetch(`${base(key)}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-0v5rvi5w': '1' },
      body: JSON.stringify({ candidates }),
    });
    if (r.ok) {
      const j = (await r.json()) as { results?: Resolved[] };
      if (Array.isArray(j.results) && j.results.length === candidates.length) return j.results;
    }
  } catch { /* fall through */ }
  return candidates.map(() => null);
}

/** The config file's settings and what `install` still has to apply; undefined when the service cannot be asked. */
export async function fetchSettings(): Promise<SettingsView | undefined> {
  try {
    const r = await fetch('/api/settings', { headers: { 'X-0v5rvi5w': '1' } });
    if (!r.ok) return undefined;
    const v = (await r.json()) as SettingsView;
    return v && v.values && Array.isArray(v.values.configDirs) && Array.isArray(v.notes) ? v : undefined;
  } catch {
    return undefined;
  }
}

export async function saveSettings(values: SettingsValues): Promise<SaveResult> {
  const r = await launchPost<SaveResult>('/api/settings', values);
  return 'field' in r || r.ok ? (r as SaveResult) : { ok: false, field: 'file', reason: r.reason };
}
