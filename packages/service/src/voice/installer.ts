import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { download } from './net.js';
import { LIBRARY, LIBRARY_VERSION, MODEL, MODEL_NAME, nativePin } from './pins.js';

export type NemotronState =
  | { state: 'unsupported'; platform: string }
  | { state: 'absent' }
  | { state: 'adding'; step: 'library' | 'model' | 'unpacking' | 'checking'; received: number; total: number }
  | { state: 'installed'; bytes: number }
  /** `installed`: the folder is there, but the engine in it does not load. */
  | { state: 'failed'; reason: string; installed: boolean };

export interface InstallerDeps {
  /** The voice folder. Work happens in `<dir>.partial`, which becomes `dir` at the end. */
  dir: string;
  platform: string; arch: string;
  download: typeof download;
  /** Runs the system tar, dropping the archive's top folder; rejects with what it printed. */
  untar(archive: string, into: string, kind: 'gz' | 'bz2', exclude?: string): Promise<void>;
  /** undefined when everything needed is there, otherwise the reason to show. */
  missingTool(): string | undefined;
  freeBytes(dir: string): number;
  /** Starts the decoder once on the given folder and resolves when the model loaded. */
  loadCheck(dir: string): Promise<void>;
}

const NEEDED_BYTES = 1.5e9;
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0];

function sizeOf(path: string): number {
  let n = 0;
  for (const e of readdirSync(path, { withFileTypes: true })) {
    const p = join(path, e.name);
    n += e.isDirectory() ? sizeOf(p) : statSync(p).size;
  }
  return n;
}

/** Adds and removes the Nemotron engine in the voice folder, and says what state it is in. */
export class Installer {
  private adding?: { step: 'library' | 'model' | 'unpacking' | 'checking'; received: number; total: number };
  private failure?: string;
  private brokenReason?: string;
  private bytes?: number;
  private abort?: AbortController;
  private cancelled = false;
  private run: Promise<void> = Promise.resolve();

  constructor(private deps: InstallerDeps) {}

  private get partial(): string { return this.deps.dir + '.partial'; }
  private installed(): boolean { return existsSync(join(this.deps.dir, 'installed.json')); }

  state(): NemotronState {
    const { platform, arch, dir } = this.deps;
    if (!nativePin(platform, arch)) return { state: 'unsupported', platform: `${platform} ${arch}` };
    if (this.adding) return { state: 'adding', ...this.adding };
    if (this.installed()) {
      if (this.brokenReason !== undefined) {
        // A re-add that failed left the old folder in place: both reasons are the user's to see.
        const again = this.failure !== undefined ? `. Adding it again failed: ${this.failure}` : '';
        return { state: 'failed', reason: `installed, but it could not be loaded: ${this.brokenReason}${again}`, installed: true };
      }
      this.bytes ??= sizeOf(dir);
      return { state: 'installed', bytes: this.bytes };
    }
    if (this.failure !== undefined) return { state: 'failed', reason: this.failure, installed: false };
    return { state: 'absent' };
  }

  add(): void {
    const { platform, arch, dir } = this.deps;
    const native = nativePin(platform, arch);
    if (!native || this.adding) return;
    this.failure = undefined;
    const refusal = this.deps.missingTool()
      ?? (this.deps.freeBytes(dirname(dir)) < NEEDED_BYTES ? `needs 1.5 GB of free disk space in ${dirname(dir)}` : undefined);
    if (refusal !== undefined) { this.failure = refusal; return; }

    this.adding = { step: 'library', received: 0, total: 0 };
    this.cancelled = false;
    const abort = this.abort = new AbortController();
    const step = (s: 'library' | 'model' | 'unpacking' | 'checking'): void => {
      if (this.cancelled) throw new Error('cancelled');
      this.adding = { step: s, received: 0, total: 0 };
    };
    const progress = (received: number, total: number): void => { if (this.adding) this.adding = { ...this.adding, received, total }; };
    const work = async (): Promise<void> => {
      const p = this.partial;
      const dl = join(p, 'download');
      rmSync(p, { recursive: true, force: true });
      mkdirSync(dl, { recursive: true });
      const fetched: Array<[string, string, 'gz' | 'bz2', string?]> = [
        [join(dl, 'library.tgz'), join(p, 'node_modules', 'sherpa-onnx-node'), 'gz'],
        [join(dl, 'native.tgz'), join(p, 'node_modules', native.name), 'gz'],
        [join(dl, 'model.tar.bz2'), join(p, 'model'), 'bz2', 'test_wavs'],
      ];
      await this.deps.download(LIBRARY, fetched[0][0], progress, abort.signal);
      await this.deps.download(native, fetched[1][0], progress, abort.signal);
      step('model');
      await this.deps.download(MODEL, fetched[2][0], progress, abort.signal);
      step('unpacking');
      for (const [archive, into, kind, exclude] of fetched) {
        mkdirSync(into, { recursive: true });
        await this.deps.untar(archive, into, kind, exclude);
        if (this.cancelled) throw new Error('cancelled');
      }
      rmSync(dl, { recursive: true, force: true });
      step('checking');
      await this.deps.loadCheck(p);
      if (this.cancelled) throw new Error('cancelled');
      writeFileSync(join(p, 'installed.json'), JSON.stringify({ model: MODEL_NAME, library: LIBRARY_VERSION }) + '\n');
      // An engine that stopped loading is replaced only now, when its replacement is known to load.
      rmSync(dir, { recursive: true, force: true });
      renameSync(p, dir);
      this.brokenReason = undefined;
      this.bytes = undefined;
    };
    this.run = work().catch(err => {
      rmSync(this.partial, { recursive: true, force: true });
      if (!this.cancelled) this.failure = reasonOf(err);
    }).finally(() => { this.adding = undefined; this.abort = undefined; });
  }

  async cancel(): Promise<void> {
    if (!this.adding) return;
    this.cancelled = true;
    this.abort?.abort();
    await this.run;
  }

  async remove(): Promise<void> {
    await this.cancel();
    rmSync(this.deps.dir, { recursive: true, force: true });
    this.failure = undefined; this.brokenReason = undefined; this.bytes = undefined;
  }

  /** Marks an installed engine as not loading; cleared by remove() and by a successful add(). */
  broken(reason: string): void { this.brokenReason = reason; }

  /** Deletes what an add left unfinished when the service last stopped. */
  sweep(): void { rmSync(this.partial, { recursive: true, force: true }); }

  /** Resolves when the running add has ended, either way. */
  settled(): Promise<void> { return this.run; }
}

/**
 * Free bytes on the disk that holds `dir`, or of its nearest folder that exists. Node before 18.15 cannot say;
 * there the check is skipped (and `statfsSync` is not imported by name, which would stop every command at load).
 */
export function freeBytes(dir: string, statfs: typeof fs.statfsSync | null = fs.statfsSync ?? null): number {
  if (typeof statfs !== 'function') return Infinity;
  let at = dir;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  const s = statfs(at);
  return s.bavail * s.bsize;
}

const run = (cmd: string, args: string[]): Promise<void> => new Promise((resolve, reject) => {
  execFile(cmd, args, { maxBuffer: 1 << 20 }, (err, _out, stderr) => {
    if (!err) return resolve();
    reject(new Error(stderr.trim().split('\n')[0] || reasonOf(err)));
  });
});

/** The real tar, tool check and disk check. `find` looks a program up on PATH. */
export function realInstallerDeps(
  dir: string, loadCheck: (dir: string) => Promise<void>, find: (name: string) => string | undefined,
  platform: string = process.platform, arch: string = process.arch,
): InstallerDeps {
  return {
    dir, platform, arch, download, loadCheck,
    untar: (archive, into, kind, exclude) => run('tar', [
      kind === 'gz' ? '-xzf' : '-xjf', archive, '-C', into, '--strip-components=1', '--no-same-owner',
      ...(exclude ? [`--exclude=${exclude}`] : []),
    ]),
    // GNU tar hands bzip2 archives to the bzip2 program; the tar on macOS unpacks them itself.
    missingTool: () => (!find('tar') ? 'tar is not installed' : platform === 'linux' && !find('bzip2') ? 'bzip2 is not installed' : undefined),
    freeBytes: d => freeBytes(d),
  };
}
