import { mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  JUMP_SCRIPT, LAUNCH_SCRIPT, NO_ANSWER, NOT_ALLOWED, PICK_SCRIPT, macOpen, macPick, osaFailure, typedLine, type Osa, type OsaResult,
} from './macdesktop.js';
import { dropTicket, ticketExists } from './ticket.js';

const ID = 'a'.repeat(32);
const ok: OsaResult = { code: 0, stdout: '', stderr: '', timedOut: false };
const spec = { cwd: '/w/proj', configDir: '/h/.claude-b', args: ['--name=it\'s "x" \\ $(y)', '-c'] };
const never = new AbortController().signal;

function rig(answer: (line: string, dir: string) => OsaResult | Promise<OsaResult> = () => ok, over: { node?: string; cli?: string; onSleep?: (t: number) => void; osaTakes?: number; onNow?: (t: number) => void } = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), 'macdesk-')), 'launch');
  let t = 0;
  const calls: Array<{ script: string; args: string[]; timeoutMs?: number }> = [];
  const osa: Osa = async (script, args, opts) => { calls.push({ script, args, timeoutMs: opts.timeoutMs }); t += over.osaTakes ?? 0; return answer(args[0], dir); };
  const open = macOpen({ osa, dir, node: over.node ?? '/opt/homebrew/bin/node', cli: over.cli ?? '/s/cli.js', now: () => { over.onNow?.(t); return t; }, sleep: async ms => { t += ms; over.onSleep?.(t); } });
  return { dir, calls, open, time: () => t };
}
const idIn = (line: string): string => /open-session ([0-9a-f]{32})$/.exec(line)![1];

describe('typedLine', () => {
  test('quotes the two install paths and carries only the id', () => {
    expect(typedLine('/opt/homebrew/bin/node', '/Users/josé/x y/cli.js', ID))
      .toBe(`exec '/opt/homebrew/bin/node' '/Users/josé/x y/cli.js' open-session ${ID}`);
  });
  test('a quote, a backslash or a control character in a path is refused', () => {
    for (const bad of ["/a/it's/node", '/a/b\\c/node', '/a/b\nc/node', '/a/b\x7fc/node', '/a/\x00/node']) {
      expect(typedLine(bad, '/s/cli.js', ID), bad).toBeUndefined();
      expect(typedLine('/n/node', bad, ID), bad).toBeUndefined();
    }
  });
});

describe('osaFailure', () => {
  test('review focus 3: names the permission, the missing answer, or the given text', () => {
    expect(osaFailure({ code: 1, stdout: '', stderr: 'execution error: Not authorized to send Apple events to Terminal. (-1743)', timedOut: false }, 'x')).toBe(NOT_ALLOWED);
    expect(osaFailure({ code: 1, stdout: '', stderr: '', timedOut: true }, 'x')).toBe(NO_ANSWER);
    expect(osaFailure({ code: 1, stdout: '', stderr: 'execution error: boom (-2700)', timedOut: false }, 'x')).toBe('x');
    expect(NOT_ALLOWED).toContain('Privacy & Security → Automation');
  });
});

describe('macOpen', () => {
  test('the script gets one argument, the typed line, and the ticket holds the request values', async () => {
    let ticket: unknown;
    const r = rig((line, dir) => {
      ticket = JSON.parse(readFileSync(join(dir, `${idIn(line)}.json`), 'utf8'));
      dropTicket(dir, idIn(line)); // the new window collected it
      return ok;
    });
    expect(await r.open(spec)).toEqual({ ok: true });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].script).toBe(LAUNCH_SCRIPT);
    expect(r.calls[0].args).toHaveLength(1);
    expect(r.calls[0].args[0]).toMatch(/^exec '\/opt\/homebrew\/bin\/node' '\/s\/cli\.js' open-session [0-9a-f]{32}$/);
    expect(r.calls[0].timeoutMs).toBe(10_000);
    expect(ticket).toEqual(spec);
  });
  test('ok as soon as the ticket is collected, which may be after the script returned', async () => {
    let line = '';
    const r = rig(l => { line = l; return ok; }, { onSleep: t => { if (t === 750) dropTicket(r.dir, idIn(line)); } });
    expect(await r.open(spec)).toEqual({ ok: true });
    expect(r.time()).toBe(750);
  });
  test('a ticket nobody collects within 10 s is deleted and the launch fails', async () => {
    let line = '';
    const r = rig(l => { line = l; return ok; });
    expect(await r.open(spec)).toEqual({ ok: false, reason: 'The terminal was opened, but the session did not start.' });
    expect(r.time()).toBe(10_000);
    expect(ticketExists(r.dir, idIn(line))).toBe(false);
  });
  test('the wait for the ticket starts when the script returns: a slow permission click does not use it up', async () => {
    let line = '';
    const r = rig(l => { line = l; return ok; }, { osaTakes: 8000, onSleep: t => { if (t === 13_000) dropTicket(r.dir, idIn(line)); } });
    expect(await r.open(spec)).toEqual({ ok: true });
    expect(r.time()).toBe(13_000);
  });
  test('a ticket collected at the very deadline counts as started', async () => {
    let line = '';
    // collected after the last look at the ticket and before the service deletes it
    const r = rig(l => { line = l; return ok; }, { onNow: t => { if (t >= 10_000) dropTicket(r.dir, idIn(line)); } });
    expect(await r.open(spec)).toEqual({ ok: true });
  });
  test('a refused permission, a silent Terminal and other errors are reported, and the ticket is deleted', async () => {
    const cases: Array<[OsaResult, string]> = [
      [{ code: 1, stdout: '', stderr: 'x (-1743)', timedOut: false }, NOT_ALLOWED],
      [{ code: 1, stdout: '', stderr: '', timedOut: true }, NO_ANSWER],
      [{ code: 1, stdout: '', stderr: 'boom', timedOut: false }, 'the terminal could not be opened'],
    ];
    for (const [result, reason] of cases) {
      const r = rig(() => result);
      expect(await r.open(spec)).toEqual({ ok: false, reason });
      expect(readdirSync(r.dir)).toEqual([]);
    }
    const r = rig(() => { throw new Error('ENOENT'); });
    expect(await r.open(spec)).toEqual({ ok: false, reason: 'the terminal could not be opened' });
    expect(readdirSync(r.dir)).toEqual([]);
  });
  test('an install path that cannot be typed safely runs nothing', async () => {
    const r = rig(() => ok, { cli: "/Users/o'brien/cli.js" });
    expect(await r.open(spec)).toEqual({ ok: false, reason: "0v5rvi5w cannot open a terminal from this install path (/Users/o'brien/cli.js)" });
    expect(r.calls).toHaveLength(0);
  });
  test('tickets left by earlier launches are swept first', async () => {
    const r = rig();
    mkdirSync(r.dir, { recursive: true });
    const old = join(r.dir, `${ID}.json`);
    writeFileSync(old, '{}');
    utimesSync(old, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    await r.open(spec);
    expect(readdirSync(r.dir)).toEqual([]);
  });
});

describe('macPick', () => {
  const pick = (result: OsaResult | Error, signal: AbortSignal = never) => {
    const calls: Array<{ script: string; args: string[]; timeoutMs?: number; signal?: AbortSignal }> = [];
    const osa: Osa = async (script, args, opts) => { calls.push({ script, args, ...opts }); if (result instanceof Error) throw result; return result; };
    return { calls, done: macPick(osa)('/w/proj', signal) };
  };
  test('returns the chosen folder without the trailing slash', async () => {
    const p = pick({ ...ok, stdout: '/w/chosen one/\n' });
    expect(await p.done).toEqual({ ok: true, path: '/w/chosen one' });
    expect(p.calls[0]).toMatchObject({ script: PICK_SCRIPT, args: ['/w/proj'], signal: never });
    expect(p.calls[0].timeoutMs).toBeUndefined();
    expect(await pick({ ...ok, stdout: '/\n' }).done).toEqual({ ok: true, path: '/' });
  });
  test('review focus 3: only -128 is a cancel; other errors are failures', async () => {
    expect(await pick({ code: 1, stdout: '', stderr: 'execution error: User canceled. (-128)', timedOut: false }).done).toEqual({ ok: false, cancelled: true });
    expect(await pick({ code: 1, stdout: '', stderr: 'execution error: boom (-1700)', timedOut: false }).done).toEqual({ ok: false, reason: 'the folder dialog failed' });
    expect(await pick({ ...ok, stdout: '\n' }).done).toEqual({ ok: false, reason: 'the folder dialog failed' });
    expect(await pick(new Error('x')).done).toEqual({ ok: false, reason: 'the folder dialog failed' });
  });
  test('a dialog closed from the page is a cancel', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await pick({ code: 1, stdout: '', stderr: '', timedOut: false }, ac.signal).done).toEqual({ ok: false, cancelled: true });
  });
});

test('the scripts are fixed text that reads its values from argv', () => {
  for (const s of [LAUNCH_SCRIPT, JUMP_SCRIPT, PICK_SCRIPT]) expect(s).toMatch(/^on run argv\n[\s\S]*\nend run$/);
  expect(LAUNCH_SCRIPT).toContain('do script (item 1 of argv)');
  expect(JUMP_SCRIPT).toContain('set selected of');
  // Un-minimising reorders the windows, so the window must be held by id, never by its position in the list.
  expect(JUMP_SCRIPT).toContain('set wid to id of w');
  expect(JUMP_SCRIPT).not.toMatch(/set (miniaturized|frontmost) of w /);
  expect(JUMP_SCRIPT).not.toMatch(/set selected of t /);
  expect(PICK_SCRIPT).toContain('default location (POSIX file (item 1 of argv))');
});
