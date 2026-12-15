import { afterEach, beforeEach, expect, test } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freeBytes, Installer, type InstallerDeps } from './installer.js';
import type { Pin } from './pins.js';

let root: string;
let dir: string;
let calls: string[];
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'inst-')); dir = join(root, 'voice'); calls = []; });
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A gate a fake waits at, so a test can look at the state in the middle of a step. */
function gate(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>(r => { open = r; });
  return { wait, open };
}

function deps(over: Partial<InstallerDeps> = {}): InstallerDeps {
  return {
    dir, platform: 'linux', arch: 'x64',
    download: async (pin: Pin, dest, onBytes) => { calls.push(`download ${pin.name}`); onBytes(10, 10); writeFileSync(dest, 'x'); },
    untar: async (archive, into, kind, exclude) => {
      calls.push(`untar ${kind}${exclude ? ` -${exclude}` : ''}`);
      expect(existsSync(archive)).toBe(true);
      mkdirSync(into, { recursive: true });
      writeFileSync(join(into, 'file'), 'abcde');
    },
    missingTool: () => undefined,
    freeBytes: () => 5e9,
    loadCheck: async d => { calls.push('loadCheck'); expect(existsSync(join(d, 'model', 'file'))).toBe(true); },
    ...over,
  };
}
const nothingLeft = (): void => { expect(existsSync(dir)).toBe(false); expect(existsSync(dir + '.partial')).toBe(false); };

test('a machine without a prebuilt library is unsupported, and add does nothing', async () => {
  const i = new Installer(deps({ platform: 'win32', arch: 'x64' }));
  expect(i.state()).toEqual({ state: 'unsupported', platform: 'win32 x64' });
  i.add();
  await i.settled();
  expect(calls).toEqual([]);
  expect(i.state()).toEqual({ state: 'unsupported', platform: 'win32 x64' });
});

test('add downloads, unpacks, checks that it loads, and only then says installed', async () => {
  const i = new Installer(deps());
  expect(i.state()).toEqual({ state: 'absent' });
  i.add();
  await i.settled();
  expect(calls).toEqual([
    'download sherpa-onnx-node', 'download sherpa-onnx-linux-x64', 'download model',
    'untar gz', 'untar gz', 'untar bz2 -test_wavs', 'loadCheck',
  ]);
  expect(i.state()).toEqual({ state: 'installed', bytes: expect.any(Number) });
  expect((i.state() as { bytes: number }).bytes).toBeGreaterThan(14);
  expect(JSON.parse(readFileSync(join(dir, 'installed.json'), 'utf8'))).toEqual({
    model: 'sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14', library: '2.0.4',
  });
  for (const f of ['node_modules/sherpa-onnx-node/file', 'node_modules/sherpa-onnx-linux-x64/file', 'model/file']) {
    expect(existsSync(join(dir, f))).toBe(true);
  }
  expect(existsSync(dir + '.partial')).toBe(false);
});

test('the state shows the step and the bytes while the model downloads', async () => {
  const g = gate();
  const i = new Installer(deps({
    download: async (pin, dest, onBytes) => {
      writeFileSync(dest, 'x');
      if (pin.name === 'model') { onBytes(212, 469); await g.wait; }
    },
  }));
  i.add();
  await new Promise(r => setTimeout(r, 10));
  expect(i.state()).toEqual({ state: 'adding', step: 'model', received: 212, total: 469 });
  i.add(); // a second click changes nothing
  g.open();
  await i.settled();
  expect(i.state().state).toBe('installed');
});

test.each([
  ['the download', { download: async () => { throw new Error('checksum mismatch for model'); } }, 'checksum mismatch for model'],
  ['unpacking', { untar: async () => { throw new Error('tar: unexpected end of file'); } }, 'tar: unexpected end of file'],
  ['the load check', { loadCheck: async () => { throw new Error('libonnxruntime.so: cannot open'); } }, 'libonnxruntime.so: cannot open'],
] as Array<[string, Partial<InstallerDeps>, string]>)('a failure in %s leaves nothing behind and can be retried', async (_n, over, reason) => {
  const d = deps(over);
  const i = new Installer(d);
  i.add();
  await i.settled();
  expect(i.state()).toEqual({ state: 'failed', reason, installed: false });
  nothingLeft();
  Object.assign(d, deps());
  i.add();
  await i.settled();
  expect(i.state().state).toBe('installed');
});

test('add is refused before any download when a tool is missing', async () => {
  const i = new Installer(deps({ missingTool: () => 'bzip2 is not installed' }));
  i.add();
  await i.settled();
  expect(i.state()).toEqual({ state: 'failed', reason: 'bzip2 is not installed', installed: false });
  expect(calls).toEqual([]);
});

test('add is refused before any download when the disk has under 1.5 GB free', async () => {
  const i = new Installer(deps({ freeBytes: () => 1e9 }));
  i.add();
  await i.settled();
  expect(i.state()).toEqual({ state: 'failed', reason: `needs 1.5 GB of free disk space in ${root}`, installed: false });
  expect(calls).toEqual([]);
});

test('cancel during a download aborts it and leaves nothing', async () => {
  let aborted = false;
  const i = new Installer(deps({
    download: (_pin, dest, _on, signal) => new Promise<void>((_res, rej) => {
      writeFileSync(dest, 'x');
      signal.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')); });
    }),
  }));
  i.add();
  await new Promise(r => setTimeout(r, 10));
  await i.cancel();
  expect(aborted).toBe(true);
  expect(i.state()).toEqual({ state: 'absent' });
  nothingLeft();
});

test('cancel during the load check still ends with nothing installed', async () => {
  const g = gate();
  const i = new Installer(deps({ loadCheck: () => g.wait }));
  i.add();
  await new Promise(r => setTimeout(r, 10));
  expect(i.state()).toMatchObject({ state: 'adding', step: 'checking' });
  const done = i.cancel();
  g.open();
  await done;
  expect(i.state()).toEqual({ state: 'absent' });
  nothingLeft();
});

test('remove deletes an installed engine', async () => {
  const i = new Installer(deps());
  i.add();
  await i.settled();
  await i.remove();
  expect(i.state()).toEqual({ state: 'absent' });
  nothingLeft();
});

test('remove while adding cancels first', async () => {
  const i = new Installer(deps({
    download: (_pin, _dest, _on, signal) => new Promise<void>((_res, rej) => { signal.addEventListener('abort', () => rej(new Error('aborted'))); }),
  }));
  i.add();
  await new Promise(r => setTimeout(r, 10));
  await i.remove();
  expect(i.state()).toEqual({ state: 'absent' });
  nothingLeft();
});

test('an installed engine that stops loading is failed, and adding again reinstalls it', async () => {
  const i = new Installer(deps());
  i.add();
  await i.settled();
  i.broken('model/encoder.int8.onnx is missing');
  expect(i.state()).toEqual({ state: 'failed', reason: 'installed, but it could not be loaded: model/encoder.int8.onnx is missing', installed: true });
  calls = [];
  i.add();
  await i.settled();
  expect(calls[0]).toBe('download sherpa-onnx-node');
  expect(i.state().state).toBe('installed');
});

test('broken says nothing about an engine that is not installed', () => {
  const i = new Installer(deps());
  i.broken('x');
  expect(i.state()).toEqual({ state: 'absent' });
});

test('sweep deletes a leftover partial folder and leaves the installed one', async () => {
  const i = new Installer(deps());
  i.add();
  await i.settled();
  mkdirSync(dir + '.partial');
  writeFileSync(join(dir + '.partial', 'half'), 'x');
  i.sweep();
  expect(existsSync(dir + '.partial')).toBe(false);
  expect(i.state().state).toBe('installed');
});

test('a re-add that fails says so next to the reason the engine does not load', async () => {
  const d = deps();
  const i = new Installer(d);
  i.add();
  await i.settled();
  i.broken('tokens.txt is missing');
  d.download = async () => { throw new Error('checksum mismatch for model'); };
  i.add();
  await i.settled();
  expect(i.state()).toEqual({
    state: 'failed', installed: true,
    reason: 'installed, but it could not be loaded: tokens.txt is missing. Adding it again failed: checksum mismatch for model',
  });
  d.freeBytes = () => 1e9;
  i.add();
  expect((i.state() as { reason: string }).reason).toContain(`Adding it again failed: needs 1.5 GB of free disk space in ${root}`);
});

test('free space is read where Node can, and not required where it cannot', () => {
  expect(freeBytes(join(root, 'not', 'there', 'yet'))).toBeGreaterThan(0);
  expect(freeBytes(root, null)).toBe(Infinity); // Node before 18.15 has no statfs
});

test('the module asks for nothing Node 18.0 lacks at load time', () => {
  const src = readFileSync(new URL('./installer.ts', import.meta.url), 'utf8');
  expect(src).not.toMatch(/import \{[^}]*statfsSync[^}]*\} from 'node:fs'/);
});
