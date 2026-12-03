import { mkdtempSync, existsSync, readdirSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { dropTicket, sweepTickets, takeTicket, ticketDir, ticketExists, writeTicket, type SessionSpec } from './ticket.js';

const spec: SessionSpec = { cwd: '/w/proj', configDir: '/h/.claude-b', args: ['--name=it\'s "x" \\ y', '-c'] };
const fresh = (): string => join(mkdtempSync(join(tmpdir(), 'ticket-')), 'launch');
const ID = 'a'.repeat(32);

describe('tickets', () => {
  test('ticketDir is fixed under the home folder', () => {
    expect(ticketDir('/h')).toBe('/h/.local/state/0v5rvi5w/launch');
  });

  test('write gives a random 32-hex id, a 0700 folder and a 0600 file', () => {
    const dir = fresh();
    const a = writeTicket(dir, spec), b = writeTicket(dir, spec);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, `${a}.json`)).mode & 0o777).toBe(0o600);
    expect(ticketExists(dir, a)).toBe(true);
  });

  test('take returns the spec once and deletes the file', () => {
    const dir = fresh();
    const id = writeTicket(dir, { ...spec, configDir: null });
    expect(takeTicket(dir, id)).toEqual({ ...spec, configDir: null });
    expect(ticketExists(dir, id)).toBe(false);
    expect(takeTicket(dir, id)).toBeUndefined();
  });

  test('review focus 1: an id that is not 32 hex digits never reaches the file system', () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '..', 'x.json'), JSON.stringify(spec));
    for (const id of ['../x', '', 'a'.repeat(31), 'A'.repeat(32), `${ID}/..`, `${ID}\n`]) {
      expect(takeTicket(dir, id)).toBeUndefined();
      expect(ticketExists(dir, id)).toBe(false);
      dropTicket(dir, id);
    }
    expect(existsSync(join(dir, '..', 'x.json'))).toBe(true);
  });

  test('review focus 2: a ticket with a wrong shape is refused and still deleted', () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    const bad = [
      '{not json', 'null', '[]',
      JSON.stringify({ ...spec, cwd: 'rel' }), JSON.stringify({ ...spec, cwd: '/w/\0x' }),
      JSON.stringify({ ...spec, args: ['a', 1] }), JSON.stringify({ ...spec, args: 'a' }),
      JSON.stringify({ ...spec, configDir: 3 }), JSON.stringify({ cwd: '/w/proj', args: [] }),
      JSON.stringify({ ...spec, args: ['a\0b'] }),
    ];
    for (const text of bad) {
      writeFileSync(join(dir, `${ID}.json`), text);
      expect(takeTicket(dir, ID), text).toBeUndefined();
      expect(existsSync(join(dir, `${ID}.json`)), text).toBe(false);
    }
  });

  test('drop removes a ticket and never throws', () => {
    const dir = fresh();
    const id = writeTicket(dir, spec);
    dropTicket(dir, id);
    expect(ticketExists(dir, id)).toBe(false);
    dropTicket(dir, id);
    dropTicket(join(dir, 'missing'), id);
    expect(dropTicket(dir, writeTicket(dir, spec))).toBe(true);
    expect(dropTicket(dir, id)).toBe(false);
  });

  test('sweep deletes old tickets, keeps new ones and other files, and tolerates a missing folder', () => {
    const dir = fresh();
    const old = writeTicket(dir, spec), young = writeTicket(dir, spec);
    writeFileSync(join(dir, 'notes.txt'), 'x');
    const now = Date.now();
    utimesSync(join(dir, `${old}.json`), new Date(now - 61_000), new Date(now - 61_000));
    utimesSync(join(dir, `${young}.json`), new Date(now - 10_000), new Date(now - 10_000));
    utimesSync(join(dir, 'notes.txt'), new Date(now - 100_000), new Date(now - 100_000));
    sweepTickets(dir, now);
    expect(readdirSync(dir).sort()).toEqual([`${young}.json`, 'notes.txt'].sort());
    sweepTickets(join(dir, 'missing'), now);
  });
});
