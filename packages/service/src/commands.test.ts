import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { claudePathFor, Commands, FRESH_MS, LOOKUP_ARGS, RETRY_MS, lookupCommands, lookupEnv, parseCommands, type SlashCommand } from './commands.js';

const answer = (commands: unknown, over: Record<string, unknown> = {}) => JSON.stringify({
  type: 'control_response',
  response: { subtype: 'success', request_id: '0v5rvi5w-commands', response: { commands }, ...over },
});
const cmd = (name: string): SlashCommand => ({ name, description: '', argumentHint: '', builtin: false });

describe('parseCommands', () => {
  it('reads name, description, argument hint and the builtin flag', () => {
    expect(parseCommands(answer([
      { name: 'compact', description: 'Free up context', argumentHint: '<instructions>', builtin: true, extra: 1 },
      { name: 'plugin:skill', description: 'A skill' },
    ]))).toEqual([
      { name: 'compact', description: 'Free up context', argumentHint: '<instructions>', builtin: true },
      { name: 'plugin:skill', description: 'A skill', argumentHint: '', builtin: false },
    ]);
  });
  it('ignores lines that are not our answer', () => {
    expect(parseCommands('not json')).toBeUndefined();
    expect(parseCommands(JSON.stringify({ type: 'system', subtype: 'hook_started' }))).toBeUndefined();
    expect(parseCommands(answer([{ name: 'x' }], { request_id: 'other' }))).toBeUndefined();
    expect(parseCommands(answer([{ name: 'x' }], { subtype: 'error' }))).toBeUndefined();
    expect(parseCommands(answer('nope'))).toBeUndefined();
  });
  it('drops malformed and duplicate entries and clips long descriptions', () => {
    const list = parseCommands(answer([
      null, 'x', { name: 5 }, { name: 'has space' }, { name: '../up' }, { name: '' }, { name: '__internal' },
      { name: 'ok', description: 'd'.repeat(1000) }, { name: 'ok', description: 'again' },
    ]))!;
    expect(list.map(c => c.name)).toEqual(['ok']);
    expect(list[0].description).toHaveLength(300);
    expect(list[0].description.endsWith('…')).toBe(true);
  });
});

describe('lookupEnv', () => {
  it('points at the session config directory, leaving the default one unset', () => {
    expect(lookupEnv('/h/.claude-personal', { PATH: '/bin' }, '/h')).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/h/.claude-personal' });
    expect(lookupEnv('/h/.claude', { PATH: '/bin', CLAUDE_CONFIG_DIR: '/elsewhere' }, '/h')).toEqual({ PATH: '/bin' });
  });
});

describe('lookupCommands', () => {
  const fake = (body: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'cmds-'));
    const file = join(dir, 'claude');
    writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  it('sends initialize to a headless claude and returns its commands without sending a prompt', async () => {
    const claude = fake(`
      const lines = [];
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', d => {
        const req = JSON.parse(d.trim().split('\\n')[0]);
        console.log(JSON.stringify({ type: 'system', subtype: 'other' }));
        console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id,
          response: { commands: [{ name: req.request.subtype }, { name: process.argv.slice(2).join(' ').replace(/[^\\w]/g, '_') }, { name: process.env.CLAUDE_CONFIG_DIR }, { name: process.cwd().split('/').pop() }] } } }));
      });
      setTimeout(() => {}, 60000);`);
    const cwd = mkdtempSync(join(tmpdir(), 'proj-'));
    const pids: [number, boolean][] = [];
    const list = await lookupCommands(claude, cwd, { ...process.env, CLAUDE_CONFIG_DIR: 'cfg' }, { onPid: (p, a) => pids.push([p, a]) });
    expect(list.map(c => c.name)).toEqual(['initialize', LOOKUP_ARGS.join(' ').replace(/[^\w]/g, '_'), 'cfg', cwd.split('/').pop()]);
    expect(LOOKUP_ARGS).toContain('-p');
    expect(LOOKUP_ARGS).toContain('--no-session-persistence');
    expect(pids[0][1]).toBe(true);
    await vi.waitFor(() => expect(pids).toEqual([[pids[0][0], true], [pids[0][0], false]]));
  });
  it('rejects when claude exits without answering, cannot be started, or does not answer in time', async () => {
    await expect(lookupCommands(fake('process.exit(3)'), tmpdir(), process.env)).rejects.toThrow('exited before answering');
    await expect(lookupCommands('/nonexistent/claude', tmpdir(), process.env)).rejects.toThrow();
    await expect(lookupCommands(fake('setTimeout(() => {}, 60000)'), tmpdir(), process.env, { timeoutMs: 300 })).rejects.toThrow('timed out');
  });
});

describe('Commands', () => {
  const setup = () => {
    let now = 1_000_000;
    const lookup = vi.fn(async (_claude: string, cwd: string, _dir: string) => [cmd(`c-${cwd}-${lookup.mock.calls.length}`)]);
    const c = new Commands(lookup, () => now);
    return { c, lookup, tick: (ms: number) => { now += ms; } };
  };
  it('looks up once per config directory and folder and reuses the list while fresh', async () => {
    const { c, lookup, tick } = setup();
    expect(await c.get('claude', '/a', '/cfg')).toEqual({ commands: [cmd('c-/a-1')], available: true });
    tick(FRESH_MS - 1);
    expect((await c.get('claude', '/a', '/cfg')).commands).toEqual([cmd('c-/a-1')]);
    expect(lookup).toHaveBeenCalledTimes(1);
    await c.get('claude', '/b', '/cfg');
    await c.get('claude', '/a', '/other');
    expect(lookup).toHaveBeenCalledTimes(3);
  });
  it('shares one lookup between concurrent requests', async () => {
    const { c, lookup } = setup();
    const [x, y] = await Promise.all([c.get('claude', '/a', '/cfg'), c.get('claude', '/a', '/cfg')]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(x).toEqual(y);
  });
  it('serves the old list while a stale one is refreshed', async () => {
    const { c, lookup, tick } = setup();
    await c.get('claude', '/a', '/cfg');
    tick(FRESH_MS);
    expect((await c.get('claude', '/a', '/cfg')).commands).toEqual([cmd('c-/a-1')]);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect((await c.get('claude', '/a', '/cfg')).commands).toEqual([cmd('c-/a-2')]));
  });
  it('reports unavailable on failure and does not retry until the back-off has passed', async () => {
    let now = 0;
    const lookup = vi.fn<(a: string, b: string, c: string) => Promise<SlashCommand[]>>().mockRejectedValueOnce(new Error('x')).mockResolvedValue([cmd('ok')]);
    const c = new Commands(lookup, () => now);
    expect(await c.get('claude', '/a', '/cfg')).toEqual({ commands: [], available: false });
    now += RETRY_MS - 1;
    expect((await c.get('claude', '/a', '/cfg')).available).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(1);
    now += 1;
    expect(await c.get('claude', '/a', '/cfg')).toEqual({ commands: [cmd('ok')], available: true });
  });
  it('ownPid is false for unrelated processes', () => {
    expect(new Commands(async () => []).ownPid(123)).toBe(false);
  });
});

describe('claudePathFor', () => {
  it('uses the running binary when the platform knows it, else claude from PATH', () => {
    const saved = process.env.OVERVIEW_CLAUDE;
    delete process.env.OVERVIEW_CLAUDE;
    try {
      expect(claudePathFor(1, '', () => '/opt/x/claude')).toBe('/opt/x/claude');
      expect(claudePathFor(1, '', () => undefined)).toBe('claude');
    } finally {
      if (saved !== undefined) process.env.OVERVIEW_CLAUDE = saved;
    }
  });
});
