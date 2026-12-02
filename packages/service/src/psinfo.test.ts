import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { MAX_SNAPSHOT_AGE_MS, parsePsLine, PsTable, realPsRunners, type PsRunners } from './psinfo.js';

// Shapes as `ps -axo pid=,ppid=,stat=,tty=,lstart=,comm=` prints them on macOS, with generic values.
const SNAPSHOT = [
  '    1     0 Ss   ??       Tue Dec  1 05:00:00 2026     /sbin/launchd',
  '  600     1 S    ??       Tue Dec  1 05:10:00 2026     /Applications/Visual Studio Code.app/Contents/MacOS/Code',
  '  700     1 S    ??       Wed Dec  2 06:00:00 2026     /Applications/Term App.app/Contents/MacOS/term',
  '  710   700 S    ttys001  Wed Dec  2 06:26:11 2026     -/bin/zsh',
  '  720   710 S+   ttys001  Wed Dec  2 06:27:35 2026     claude',
  '  730   720 Z    ??       Wed Dec  2 06:30:00 2026     (node)',
  '  800     1 T    ??       Wed Dec  2 06:40:00 2026     claude',
  '  810     1 T    ttys004  Mon Nov 30 11:00:00 2026     claude',
  '  900   901 S    ??       Wed Dec  2 07:00:00 2026     loop-a',
  '  901   900 S    ??       Wed Dec  2 07:00:00 2026     loop-b',
  'garbage line',
  '  950     1 S    ??       Wed Dec  2 07:10:00 2026     ',
].join('\n');

function setup(o: { one?: Record<number, string>; exists?: boolean } = {}) {
  const s = {
    all: (async () => SNAPSHOT) as () => Promise<string>,
    oneCalls: [] as number[], logs: [] as string[], time: 1000,
  };
  const runners: PsRunners = {
    all: () => s.all(),
    one: pid => { s.oneCalls.push(pid); return o.one?.[pid]; },
    now: () => s.time,
    log: m => { s.logs.push(m); },
    exists: () => o.exists ?? true,
  };
  return { s, table: new PsTable(runners) };
}

test('parsePsLine reads a row, keeps spaces in the command, and skips what does not fit', () => {
  expect(parsePsLine(SNAPSHOT.split('\n')[1])).toEqual({
    pid: 600, ppid: 1, stat: 'S', tty: '??', lstart: 'Tue Dec 1 05:10:00 2026',
    comm: '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
  });
  expect(parsePsLine('garbage line')).toBeUndefined();
  expect(parsePsLine('')).toBeUndefined();
  expect(parsePsLine('  950     1 S    ??       Wed Dec  2 07:10:00 2026     ')).toBeUndefined();
  expect(parsePsLine('  730   720 Z    ??       Wed Dec  2 06:30:00 2026     (node)')!.comm).toBe('(node)');
});

test('startOf comes from the snapshot only, and a stopped process without a terminal is not live', async () => {
  const { s, table } = setup();
  await table.refresh();
  expect(table.startOf(720)).toBe('Wed Dec 2 06:27:35 2026');
  expect(table.startOf(800)).toBeUndefined();
  expect(table.startOf(810)).toBe('Mon Nov 30 11:00:00 2026');
  expect(table.startOf(12345)).toBeUndefined();
  expect(s.oneCalls).toEqual([]);
});

test('comm is the short name and ttyOf a device path', async () => {
  const { table } = setup();
  await table.refresh();
  expect(table.comm(600)).toBe('Code');
  expect(table.comm(710)).toBe('zsh');
  expect(table.comm(720)).toBe('claude');
  expect(table.ttyOf(720)).toBe('/dev/ttys001');
  expect(table.ttyOf(600)).toBeUndefined();
});

test('ancestors walks parents and stops at pid 1 and at a loop', async () => {
  const { table } = setup();
  await table.refresh();
  expect(table.ancestors(720)).toEqual([710, 700]);
  expect(table.ancestors(900)).toEqual([901, 900]); // as the /proc walk: stops when a parent repeats
  expect(table.ancestors(1)).toEqual([]);
});

test('exeOf is the command when it is an existing absolute path', async () => {
  const yes = setup({ exists: true });
  await yes.table.refresh();
  expect(yes.table.exeOf(600)).toBe('/Applications/Visual Studio Code.app/Contents/MacOS/Code');
  expect(yes.table.exeOf(720)).toBeUndefined();
  const no = setup({ exists: false });
  await no.table.refresh();
  expect(no.table.exeOf(600)).toBeUndefined();
});

test('members work when detached from the table', async () => {
  const { table } = setup();
  await table.refresh();
  const { ancestors, comm, ttyOf, startOf, exeOf } = table;
  expect(ancestors(720)).toEqual([710, 700]);
  expect(comm(720)).toBe('claude');
  expect(ttyOf(720)).toBe('/dev/ttys001');
  expect(startOf(720)).toBe('Wed Dec 2 06:27:35 2026');
  expect(exeOf(720)).toBeUndefined();
});

test('a pid missing from the snapshot is looked up once, and a dead one once per snapshot', async () => {
  const { s, table } = setup({ one: { 990: '  990   720 S    ??       Wed Dec  2 08:00:00 2026     /bin/sh\n' } });
  await table.refresh();
  expect(table.ancestors(990)).toEqual([720, 710, 700]);
  expect(table.comm(990)).toBe('sh');
  expect(s.oneCalls).toEqual([990]);
  expect(table.comm(991)).toBeUndefined();
  expect(table.comm(991)).toBeUndefined();
  expect(s.oneCalls).toEqual([990, 991]);
  await table.refresh();
  expect(table.comm(991)).toBeUndefined();
  expect(s.oneCalls).toEqual([990, 991, 991]);
});

test('a bad pid is unknown and never reaches ps', async () => {
  const { s, table } = setup();
  await table.refresh();
  for (const pid of [0, -5, 1.5, NaN, 2 ** 60]) {
    expect(table.comm(pid)).toBeUndefined();
    expect(table.ttyOf(pid)).toBeUndefined();
    expect(table.ancestors(pid)).toEqual([]);
  }
  expect(s.oneCalls).toEqual([]);
});

test('a failed snapshot keeps the previous one and is logged once per run of failures', async () => {
  const { s, table } = setup();
  await table.refresh();
  s.all = async () => { throw new Error('ps timed out'); };
  await table.refresh();
  expect(table.startOf(720)).toBe('Wed Dec 2 06:27:35 2026');
  expect(s.logs).toHaveLength(1);
  await table.refresh();
  expect(s.logs).toHaveLength(1);
  s.all = async () => SNAPSHOT;
  await table.refresh();
  s.all = async () => 'garbage line\n';
  await table.refresh();
  expect(s.logs).toHaveLength(2);
  expect(table.comm(720)).toBe('claude');
});

test('a snapshot older than the limit, or none at all, answers unknown without asking ps', async () => {
  const { s, table } = setup();
  expect(table.startOf(720)).toBeUndefined();
  expect(table.ancestors(720)).toEqual([]);
  await table.refresh();
  s.time += MAX_SNAPSHOT_AGE_MS;
  expect(table.startOf(720)).toBe('Wed Dec 2 06:27:35 2026');
  s.time += 1;
  expect(table.startOf(720)).toBeUndefined();
  expect(table.ancestors(720)).toEqual([]);
  expect(table.comm(990)).toBeUndefined();
  expect(s.oneCalls).toEqual([]);
});

test.skipIf(process.platform !== 'darwin')('the real ps gives this process a UTC start time, parents and a name', async () => {
  const table = new PsTable(realPsRunners());
  await table.refresh();
  const started = Date.parse(`${table.startOf(process.pid)} UTC`);
  expect(Math.abs(started - (Date.now() - process.uptime() * 1000))).toBeLessThan(5000);
  expect(table.ancestors(process.pid).length).toBeGreaterThan(0);
  const name = table.comm(process.pid)!;
  expect(name.length).toBeGreaterThan(0);
  expect(name).not.toContain('/');
  const child = spawn('/bin/sleep', ['5'], { stdio: 'ignore' });
  try {
    await new Promise(r => child.once('spawn', r));
    expect(table.comm(child.pid!)).toBe('sleep');
  } finally { child.kill(); }
});

// A stand-in for a ps that hangs and ignores the polite signal, as a stuck process can.
test('a ps that hangs and ignores SIGTERM is cut off at the timeout, in both runners', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-hang-'));
  const fake = join(dir, 'ps');
  writeFileSync(fake, "#!/bin/sh\ntrap '' TERM\nwhile :; do :; done\n", { mode: 0o755 });
  try {
    const runners = realPsRunners({ ps: fake, snapshotTimeoutMs: 300, lookupTimeoutMs: 300 });
    let t = Date.now();
    await expect(runners.all()).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(2000);
    t = Date.now();
    expect(runners.one(1)).toBeUndefined();
    expect(Date.now() - t).toBeLessThan(2000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 4000);
