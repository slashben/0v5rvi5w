import { execFile } from 'node:child_process';

export const GIT_TIMEOUT_MS = 5000;
export const MAX_CHANGED = 500;
export const MAX_DIFF_BYTES = 1_048_576;
/** How long a workspace's file list is reused. */
export const FILES_TTL_MS = 5000;
/**
 * Put before every git command. A repository's own configuration must not be able to start a program
 * (fsmonitor, pager) and a read must not take locks or write the index. A path from a request is a path and
 * nothing else: without --literal-pathspecs, `:/` or `:(top)x` would reach files outside the workspace folder.
 */
export const GIT_SAFE = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.pager=cat'] as const;

/** Runs git with these arguments in `cwd`. Rejects when git cannot be started or times out. */
export type GitRun = (args: string[], cwd: string, stdin?: string) => Promise<{ code: number; stdout: Buffer }>;
export type ChangeStatus = 'M' | 'A' | 'D' | 'R' | 'U' | '?';
export type GitSummary =
  | { repo: false }
  | { repo: true; branch?: string; detached?: string; head: boolean; changed: { path: string; status: ChangeStatus }[]; more: number };

function statusOf(x: string, y: string): ChangeStatus | undefined {
  if (x === '?' && y === '?') return '?';
  if (x === '!') return undefined;
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'U';
  const c = x !== ' ' ? x : y;
  if (c === 'A' || c === 'C') return 'A';
  if (c === 'D') return 'D';
  if (c === 'R') return 'R';
  return 'M';
}

/** Parses `status --porcelain=v1 -z`. Paths are relative to the repository's top folder. */
function parseStatus(out: string): { path: string; status: ChangeStatus }[] {
  const parts = out.split('\0');
  const res: { path: string; status: ChangeStatus }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    const x = p[0], y = p[1];
    // A rename or copy is followed by the old name as its own entry.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++;
    const status = statusOf(x, y);
    if (status) res.push({ path: p.slice(3), status });
  }
  return res;
}

const line = (b: Buffer): string => b.toString('utf8').replace(/\r?\n$/, '');

/** Read-only questions about a workspace folder. Every failure reads as "not a repository". */
export class Git {
  private fileCache = new Map<string, { at: number; files: string[] }>();
  constructor(private run: GitRun, private now: () => number = Date.now) {}

  /** The folder's path inside its repository ('' at the top, otherwise ending in '/'); undefined when not in one. */
  private async prefix(root: string): Promise<string | undefined> {
    const r = await this.run(['rev-parse', '--show-prefix'], root);
    return r.code === 0 ? line(r.stdout) : undefined;
  }

  async summary(root: string): Promise<GitSummary> {
    try {
      const prefix = await this.prefix(root);
      if (prefix === undefined) return { repo: false };
      const sym = await this.run(['symbolic-ref', '--short', '-q', 'HEAD'], root);
      const branch = sym.code === 0 ? line(sym.stdout) : '';
      const head = (await this.run(['rev-parse', '--verify', '-q', 'HEAD'], root)).code === 0;
      let detached = '';
      if (!branch && head) {
        const short = await this.run(['rev-parse', '--short', 'HEAD'], root);
        if (short.code === 0) detached = line(short.stdout);
      }
      const st = await this.run(['status', '--porcelain=v1', '-z', '--', '.'], root);
      if (st.code !== 0) return { repo: false };
      const all = parseStatus(st.stdout.toString('utf8'))
        .filter(c => c.path.startsWith(prefix))
        .map(c => ({ path: c.path.slice(prefix.length), status: c.status }))
        .filter(c => c.path !== '');
      return {
        repo: true, ...(branch ? { branch } : {}), ...(detached ? { detached } : {}), head,
        changed: all.slice(0, MAX_CHANGED), more: Math.max(0, all.length - MAX_CHANGED),
      };
    } catch {
      return { repo: false };
    }
  }

  async diff(root: string, path: string): Promise<{ diff: string; truncated: boolean } | undefined> {
    try {
      const r = await this.run(['diff', '--no-ext-diff', '--no-textconv', '--no-color', 'HEAD', '--', path], root);
      if (r.code !== 0) return undefined;
      if (r.stdout.length <= MAX_DIFF_BYTES) return { diff: r.stdout.toString('utf8'), truncated: false };
      const cut = r.stdout.subarray(0, MAX_DIFF_BYTES);
      const nl = cut.lastIndexOf(0x0a);
      return { diff: cut.subarray(0, nl + 1).toString('utf8'), truncated: true };
    } catch {
      return undefined;
    }
  }

  async files(root: string): Promise<string[] | undefined> {
    const hit = this.fileCache.get(root);
    if (hit && this.now() - hit.at <= FILES_TTL_MS) return hit.files;
    try {
      const r = await this.run(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root);
      if (r.code !== 0) return undefined;
      const files = [...new Set(r.stdout.toString('utf8').split('\0').filter(Boolean))];
      this.fileCache.set(root, { at: this.now(), files });
      return files;
    } catch {
      return undefined;
    }
  }

  async ignored(root: string, paths: string[]): Promise<Set<string>> {
    if (paths.length === 0) return new Set();
    try {
      // check-ignore refuses literal pathspecs, so they are switched back on for it; a name that starts with
      // ':' is given as './:name' so that it cannot be read as pathspec magic.
      const sent = paths.map(p => (p.startsWith(':') ? `./${p}` : p));
      const r = await this.run(['--no-literal-pathspecs', 'check-ignore', '-z', '--stdin'], root, sent.join('\0') + '\0');
      // Exit 1 means none of them is ignored.
      if (r.code !== 0) return new Set();
      const hit = new Set(r.stdout.toString('utf8').split('\0').filter(Boolean));
      return new Set(paths.filter((p, i) => hit.has(sent[i])));
    } catch {
      return new Set();
    }
  }
}

export function realGitRun(gitPath: string): GitRun {
  return (args, cwd, stdin) => new Promise((resolve, reject) => {
    const child = execFile(gitPath, [...GIT_SAFE, ...args], {
      cwd, encoding: 'buffer', timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    }, (err, stdout) => {
      if (!err) { resolve({ code: 0, stdout }); return; }
      const code = (err as { code?: unknown }).code;
      // A numeric code is git's own exit status; anything else (ENOENT, a timeout kill, too much output) is a failure to run.
      if (typeof code === 'number' && !(err as { killed?: boolean }).killed) resolve({ code, stdout });
      else reject(err);
    });
    child.stdin?.on('error', () => { /* the program exited without reading */ });
    child.stdin?.end(stdin ?? '');
  });
}
