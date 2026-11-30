// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SessionView } from '@0v5rvi5w/service/store';
import { ago, boxLine } from './format';

const v = (o: Partial<SessionView>): SessionView => ({
  key: '1', name: 'n', cwd: '/a/b', folder: 'b', kind: 'interactive', state: 'working', column: 'working',
  hooked: true, line: 'Editing x.ts', since: 0, stateSince: 0, rev: 0, control: 'none', asks: [], awaitingAnswer: false, ...o,
});
const NOW = 10_000_000;

describe('ago', () => {
  it('formats', () => {
    expect(ago(30_000)).toBe('just now');
    expect(ago(9 * 60_000)).toBe('9 min');
    expect(ago(2 * 3600_000)).toBe('2h');
    expect(ago(3 * 86400_000)).toBe('3d');
  });
});

describe('boxLine', () => {
  it('working', () => {
    expect(boxLine(v({ since: NOW - 11 * 60_000 }), NOW)).toBe('Editing x.ts · 11 min');
  });
  it('blocked permission', () => {
    expect(boxLine(v({ state: 'blocked', blockedKind: 'permission', line: 'run `ls`' }), NOW)).toBe('⚠ Permission: run `ls`');
  });
  it('blocked question', () => {
    expect(boxLine(v({ state: 'blocked', blockedKind: 'question', line: 'Which?' }), NOW)).toBe('? Which?');
  });
  it('done-unseen with and without line', () => {
    const d = { state: 'done-unseen' as const, since: NOW - 9 * 60_000 };
    expect(boxLine(v({ ...d, line: 'Digest sent' }), NOW)).toBe('✓ Done 9 min ago: "Digest sent"');
    expect(boxLine(v({ ...d, line: '' }), NOW)).toBe('✓ Done 9 min ago');
  });
  it('idle with and without activity', () => {
    expect(boxLine(v({ state: 'idle', since: NOW - 3 * 86400_000 }), NOW)).toBe('Finished 3d ago');
    expect(boxLine(v({ state: 'idle', since: 0 }), NOW)).toBe('No activity yet');
  });
});
