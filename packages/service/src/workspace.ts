import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

/** Largest file sent to the viewer. */
export const MAX_FILE_BYTES = 1_048_576;
export const MAX_DIR_ENTRIES = 2000;
/** A NUL byte within this many leading bytes makes a file binary. */
export const BINARY_SNIFF = 8192;

export interface TreeEntry { name: string; type: 'dir' | 'file'; ignored?: true }
export type FileView =
  | { kind: 'text'; text: string; size: number }
  | { kind: 'binary'; size: number }
  | { kind: 'too-large'; size: number }
  | { kind: 'error'; reason: 'File not found' | 'Not a file' | 'Could not read the file' };

const real = (p: string): string | undefined => { try { return realpathSync(p); } catch { return undefined; } };
/** True for `.git` in any letter case: on a case-insensitive disk (the macOS default) `.GIT` is the same folder. */
export const isGitName = (name: string): boolean => name.toLowerCase() === '.git';
const hasGit = (rel: string): boolean => rel.split(/[\\/]/).some(isGitName);

/**
 * The absolute real path of `rel` under `root`, when it is the root or inside it after symlinks are
 * resolved and no part of it is a `.git` folder. Everything else (missing, outside, `.git`) is undefined,
 * so callers cannot tell those cases apart.
 */
export function resolveInside(root: string, rel: string): string | undefined {
  if (rel.includes('\0') || isAbsolute(rel) || hasGit(rel)) return undefined;
  const base = real(root);
  if (base === undefined) return undefined;
  const target = real(join(base, rel));
  if (target === undefined) return undefined;
  if (target !== base && !target.startsWith(base.endsWith(sep) ? base : base + sep)) return undefined;
  if (hasGit(relative(base, target))) return undefined;
  return target;
}

const kindOf = (abs: string): 'dir' | 'file' | undefined => {
  try { const s = statSync(abs); return s.isDirectory() ? 'dir' : 'file'; } catch { return undefined; }
};

/**
 * One folder's entries: folders first, then files, by name. `.git` is never listed. A symlink is listed by
 * what it points to; one that is broken or leads outside the root is listed as a file (it cannot be opened).
 */
export async function listDir(
  root: string, dir: string,
  opts: { all: boolean; ignored: (root: string, paths: string[]) => Promise<Set<string>> },
): Promise<{ entries: TreeEntry[]; more: number } | undefined> {
  const abs = resolveInside(root, dir);
  if (abs === undefined || kindOf(abs) !== 'dir') return undefined;
  let names: string[];
  try { names = readdirSync(abs).filter(n => !isGitName(n)); } catch { return undefined; }
  const prefix = dir.replace(/\/+$/, '');
  const relOf = (n: string): string => (prefix ? `${prefix}/${n}` : n);
  const ignored = names.length ? await opts.ignored(root, names.map(relOf)) : new Set<string>();
  let entries: TreeEntry[] = [];
  for (const name of names) {
    const isIgnored = ignored.has(relOf(name));
    if (isIgnored && !opts.all) continue;
    const inside = resolveInside(root, relOf(name));
    const type = inside !== undefined && kindOf(inside) === 'dir' ? 'dir' : 'file';
    entries.push(isIgnored ? { name, type, ignored: true } : { name, type });
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  const more = Math.max(0, entries.length - MAX_DIR_ENTRIES);
  if (more) entries = entries.slice(0, MAX_DIR_ENTRIES);
  return { entries, more };
}

function sniffBinary(abs: string, size: number): boolean {
  const buf = Buffer.alloc(Math.min(size, BINARY_SNIFF));
  const fd = openSync(abs, 'r');
  try { return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).includes(0); } finally { closeSync(fd); }
}

/** A file's content for the viewer. A file over the limit is not read. */
export function readFileView(root: string, path: string): FileView {
  const abs = resolveInside(root, path);
  if (abs === undefined) return { kind: 'error', reason: 'File not found' };
  try {
    const st = statSync(abs);
    if (!st.isFile()) return { kind: 'error', reason: 'Not a file' };
    if (st.size > MAX_FILE_BYTES) return { kind: 'too-large', size: st.size };
    if (sniffBinary(abs, st.size)) return { kind: 'binary', size: st.size };
    const buf = readFileSync(abs);
    // The file may have grown since the stat.
    if (buf.length > MAX_FILE_BYTES) return { kind: 'too-large', size: buf.length };
    return { kind: 'text', text: buf.toString('utf8'), size: buf.length };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'error', reason: 'File not found' } : { kind: 'error', reason: 'Could not read the file' };
  }
}
