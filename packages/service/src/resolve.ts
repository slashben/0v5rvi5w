import { statSync } from 'node:fs';
import { posix } from 'node:path';
import { resolveInside } from './workspace.js';

export const MAX_CANDIDATES = 50;
export const MAX_CANDIDATE_LENGTH = 500;

export type Resolved =
  | { kind: 'file' | 'dir'; path: string; line?: number; endLine?: number }
  | { kind: 'outside' }
  | null;

const LINE_SUFFIX = /(?::(\d+)(?:-(\d+)|:\d+)?|#L(\d+)(?:-L?(\d+))?)$/;

/**
 * A file reference as Claude writes it: a path with an optional line (`:12`, `:12:5`, `:12-20`, `#L12`,
 * `#L12-L20`). `file://` is stripped. Undefined for text that cannot be a path.
 */
export function parseCandidate(text: string): { path: string; line?: number; endLine?: number } | undefined {
  if (!text || /\s|\0/.test(text)) return undefined;
  let rest = text;
  let fromUrl = false;
  if (/^file:\/\//i.test(rest)) { rest = rest.slice('file://'.length); fromUrl = true; }
  else if (/^[a-z][a-z0-9+.-]*:\/\/|^mailto:/i.test(rest)) return undefined;
  let line: number | undefined;
  let endLine: number | undefined;
  const m = LINE_SUFFIX.exec(rest);
  if (m && m.index > 0) {
    rest = rest.slice(0, m.index);
    const a = Number(m[1] ?? m[3]);
    const b = Number(m[2] ?? m[4]);
    if (a > 0) { line = a; if (b > a) endLine = b; }
  }
  if (fromUrl) { try { rest = decodeURIComponent(rest); } catch { return undefined; } }
  if (!rest || /^[:#]/.test(rest) || rest.includes('\0')) return undefined;
  return { path: rest, ...(line ? { line } : {}), ...(endLine ? { endLine } : {}) };
}

export interface ResolveDeps {
  /** What `rel` (relative to root) is, after the workspace path rules; undefined when it cannot be opened. */
  kind: (root: string, rel: string) => 'file' | 'dir' | undefined;
  /** The workspace's file list, relative to root; undefined when there is none (not a repository). */
  files: (root: string) => Promise<string[] | undefined>;
}

export function pathKind(root: string, rel: string): 'file' | 'dir' | undefined {
  const abs = resolveInside(root, rel);
  if (abs === undefined) return undefined;
  try { return statSync(abs).isDirectory() ? 'dir' : 'file'; } catch { return undefined; }
}

/** Decides for each candidate whether it names a file or folder of the workspace. Results keep the input order. */
export async function resolveCandidates(root: string, candidates: string[], deps: ResolveDeps): Promise<Resolved[]> {
  const base = root.replace(/\/+$/, '') || '/';
  let list: Promise<string[] | undefined> | undefined;
  const files = (): Promise<string[] | undefined> => (list ??= deps.files(root));
  const out: Resolved[] = [];
  for (const c of candidates) {
    const p = parseCandidate(c);
    if (!p) { out.push(null); continue; }
    const lines = { ...(p.line ? { line: p.line } : {}), ...(p.endLine ? { endLine: p.endLine } : {}) };
    const hit = (rel: string): Resolved => {
      const kind = deps.kind(root, rel);
      return kind ? { kind, path: rel, ...lines } : null;
    };
    if (p.path === '~' || p.path.startsWith('~/')) { out.push({ kind: 'outside' }); continue; }
    if (p.path.startsWith('/')) {
      // Decided on the text alone: a path elsewhere is never looked up, so this cannot probe the disk.
      const norm = posix.normalize(p.path);
      if (norm !== base && !norm.startsWith(base === '/' ? '/' : `${base}/`)) { out.push({ kind: 'outside' }); continue; }
      const rel = norm.slice(base.length).replace(/^\/+|\/+$/g, '');
      out.push(rel ? hit(rel) : null);
      continue;
    }
    const rel = posix.normalize(p.path).replace(/\/+$/, '');
    if (rel === '.' || rel === '' || rel === '..' || rel.startsWith('../')) { out.push(null); continue; }
    const exact = hit(rel);
    if (exact) { out.push(exact); continue; }
    const all = await files();
    if (!all) { out.push(null); continue; }
    const matches = rel.includes('/')
      ? all.filter(f => f.endsWith(`/${rel}`))
      : all.filter(f => f === rel || f.endsWith(`/${rel}`));
    out.push(matches.length === 1 ? hit(matches[0]) : null);
  }
  return out;
}
