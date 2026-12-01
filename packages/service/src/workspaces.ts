import type { Git, GitSummary } from './git.js';
import { pathKind, resolveCandidates, type Resolved } from './resolve.js';
import { listDir, readFileView, type FileView, type TreeEntry } from './workspace.js';

export type { TreeEntry, FileView } from './workspace.js';
export type { GitSummary, ChangeStatus } from './git.js';
export type { Resolved } from './resolve.js';
export type DiffView = { diff: string; truncated: boolean } | { kind: 'error'; reason: string };

/**
 * What the dashboard may read from a workspace folder. `root` is always a folder the caller has already
 * checked to be a running session's working folder; every path below it goes through the workspace path rules.
 */
export class Workspaces {
  constructor(private gitQueries: Git) {}

  git(root: string): Promise<GitSummary> { return this.gitQueries.summary(root); }

  tree(root: string, dir: string, all: boolean): Promise<{ entries: TreeEntry[]; more: number } | undefined> {
    return listDir(root, dir, { all, ignored: (r, paths) => this.gitQueries.ignored(r, paths) });
  }

  file(root: string, path: string): FileView { return readFileView(root, path); }

  async diff(root: string, path: string): Promise<DiffView> {
    // A deleted file has a diff but no path on disk, so the path is checked as text only; git gets it after `--`.
    const bad = path === '' || path.includes('\0') || path.startsWith('/') || path.split('/').some(s => s === '..' || s === '.git');
    const d = bad ? undefined : await this.gitQueries.diff(root, path);
    return d ?? { kind: 'error', reason: 'File not found' };
  }

  resolve(root: string, candidates: string[]): Promise<Resolved[]> {
    return resolveCandidates(root, candidates, { kind: pathKind, files: r => this.gitQueries.files(r) });
  }
}
