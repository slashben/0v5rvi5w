// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SessionView } from '@0v5rvi5w/service/store';
import { ago, bgTitle, boxLine, modelFamily, modelName } from './format';

const v = (o: Partial<SessionView>): SessionView => ({
  key: '1', name: 'n', cwd: '/a/b', folder: 'b', kind: 'interactive', state: 'working', column: 'working',
  hooked: true, line: 'Editing x.ts', since: 0, stateSince: 0, rev: 0, control: 'none', asks: [], awaitingAnswer: false, color: 0, background: [], held: false, ...o,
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
  it('in the first minute says "just now" without "ago"', () => {
    const since = NOW - 20_000;
    expect(boxLine(v({ state: 'done-unseen', since, line: 'Digest sent' }), NOW)).toBe('✓ Done just now: "Digest sent"');
    expect(boxLine(v({ state: 'done-unseen', since, line: '' }), NOW)).toBe('✓ Done just now');
    expect(boxLine(v({ state: 'idle', since }), NOW)).toBe('Finished just now');
  });
});

describe('model names', () => {
  it.each([
    ['claude-opus-5-5', 'Opus 5.5', 'opus'],
    ['claude-fable-5-2', 'Fable 5.2', 'fable'],
    ['claude-fable-5', 'Fable 5', 'fable'],
    ['claude-opus-4-8', 'Opus 4.8', 'opus'],
    ['claude-haiku-5-5', 'Haiku 5.5', 'haiku'],
    ['claude-opus-4-8-20250101', 'Opus 4.8', 'opus'],
    ['claude-sonnet-5-5[1m]', 'Sonnet 5.5 [1m]', 'sonnet'],
    ['claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-20241022'],
    ['some-other-model', 'some-other-model', 'some-other-model'],
  ])('%s', (id, name, family) => {
    expect(modelName(id)).toBe(name);
    expect(modelFamily(id)).toBe(family);
  });
});

describe('bgTitle', () => {
  it('one line per task, named by its kind', () => {
    expect(bgTitle([
      { id: 'a', kind: 'agent', label: 'Review branch', agentType: 'general-purpose', startedAt: 0 },
      { id: 'b', kind: 'agent', label: 'Explore', startedAt: 0 },
      { id: 'c', kind: 'command', label: 'npm run dev', startedAt: 0 },
      { id: 'm', kind: 'monitor', label: 'CI checks', startedAt: 0 },
    ])).toBe('general-purpose: Review branch\nagent: Explore\ncommand: npm run dev\nmonitor: CI checks');
  });
});
