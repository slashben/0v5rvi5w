export interface StateMessage {
  type: 'state'; workspaceName: string; terminalPids: number[]; activePid: number | null; focused: boolean;
  /** What to open to reach this window again; see workspacePathOf. */
  workspacePath?: string;
}

interface UriLike { scheme: string; fsPath: string }

/**
 * The path that names this window: its saved workspace file, or the folder of a single-folder window. Local
 * files only. An unsaved multi-folder workspace has none: opening one of its folders would open another window.
 */
export function workspacePathOf(file: UriLike | undefined, folders: ReadonlyArray<UriLike> | undefined): string | undefined {
  if (file) return file.scheme === 'file' ? file.fsPath : undefined;
  return folders?.length === 1 && folders[0].scheme === 'file' ? folders[0].fsPath : undefined;
}

export const RECONNECT_MS = 5000;

/** Builds the state frame; terminals without a pid (undefined) are skipped. */
export function buildState(
  workspaceName: string | undefined, pids: Array<number | undefined>, activePid: number | undefined, focused: boolean,
  workspacePath?: string,
): StateMessage {
  return {
    type: 'state', workspaceName: workspaceName ?? '',
    terminalPids: pids.filter((p): p is number => typeof p === 'number'),
    activePid: activePid ?? null, focused,
    ...(workspacePath ? { workspacePath } : {}),
  };
}

export interface ShowRequest { id: string; pid: number }

/** Parses a service frame; returns a show request or undefined for anything else. */
export function parseShow(raw: string): ShowRequest | undefined {
  try {
    const m = JSON.parse(raw);
    if (m && m.type === 'show' && typeof m.id === 'string' && Number.isInteger(m.pid)) return { id: m.id, pid: m.pid };
  } catch { /* ignore */ }
  return undefined;
}

export interface TypeRequest { id: string; pid: number; text: string }

/** Parses a `type` frame; text must be a string of 1..200_000 chars. */
export function parseType(raw: string): TypeRequest | undefined {
  try {
    const m = JSON.parse(raw);
    if (m && m.type === 'type' && typeof m.id === 'string' && Number.isInteger(m.pid)
      && typeof m.text === 'string' && m.text.length >= 1 && m.text.length <= 200_000) {
      return { id: m.id, pid: m.pid, text: m.text };
    }
  } catch { /* ignore */ }
  return undefined;
}

export const typedReply = (id: string, ok: boolean) => JSON.stringify({ type: 'typed', id, ok });

export const shownReply = (id: string, ok: boolean) => JSON.stringify({ type: 'shown', id, ok });

/** Reconnect policy: retry after a fixed delay unless the extension is shutting down. */
export function reconnectDelay(disposed: boolean): number | undefined {
  return disposed ? undefined : RECONNECT_MS;
}

/** Sequence guard: `begin()` returns a check that is true only while no newer `begin()` has happened. */
export function latestOnly(): () => () => boolean {
  let seq = 0;
  return () => {
    const mine = ++seq;
    return () => mine === seq;
  };
}
