import { describe, expect, test } from 'vitest';
import { enterSession } from './opensession.js';
import type { SessionSpec } from './ticket.js';

const ID = 'c'.repeat(32);
function rig(spec: SessionSpec | undefined, over: { chdirFails?: boolean; env?: Record<string, string | undefined> } = {}) {
  const log: string[] = [];
  const env: Record<string, string | undefined> = over.env ?? { CLAUDE_CONFIG_DIR: '/h/.claude-old', PATH: '/bin' };
  const result = enterSession(ID, {
    take: id => { log.push(`take ${id}`); return spec; },
    chdir: dir => { log.push(`chdir ${dir}`); if (over.chdirFails) throw new Error('ENOENT'); },
    env,
  });
  return { result, log, env };
}

describe('enterSession', () => {
  test('collects the ticket, enters the folder and sets the config folder', () => {
    const r = rig({ cwd: '/w/proj', configDir: '/h/.claude-b', args: ['--name=x', '-c'] });
    expect(r.result).toEqual({ ok: true, args: ['--name=x', '-c'] });
    expect(r.log).toEqual([`take ${ID}`, 'chdir /w/proj']);
    expect(r.env).toEqual({ CLAUDE_CONFIG_DIR: '/h/.claude-b', PATH: '/bin' });
  });
  test("Claude Code's default config folder unsets the variable the shell may carry", () => {
    const r = rig({ cwd: '/w/proj', configDir: null, args: [] });
    expect(r.result).toEqual({ ok: true, args: [] });
    expect('CLAUDE_CONFIG_DIR' in r.env).toBe(false);
    expect(r.env.PATH).toBe('/bin');
  });
  test('no ticket: the launch has expired and nothing is touched', () => {
    const r = rig(undefined);
    expect(r.result).toEqual({ ok: false, message: 'this launch has expired' });
    expect(r.log).toEqual([`take ${ID}`]);
    expect(r.env.CLAUDE_CONFIG_DIR).toBe('/h/.claude-old');
  });
  test('a folder that is gone is reported and the environment is left alone', () => {
    const r = rig({ cwd: '/w/gone', configDir: null, args: [] }, { chdirFails: true });
    expect(r.result).toEqual({ ok: false, message: 'cannot open /w/gone' });
    expect(r.env.CLAUDE_CONFIG_DIR).toBe('/h/.claude-old');
  });
});
