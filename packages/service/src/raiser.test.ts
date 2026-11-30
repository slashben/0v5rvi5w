import { describe, expect, it } from 'vitest';
import { WindowCallsRaiser, matchTerminal, matchVsCode, type Win } from './raiser.js';

const w = (id: number, wmClass: string, title: string): Win => ({ id, wmClass, title });

describe('WindowCallsRaiser', () => {
  it('list parses busctl JSON', async () => {
    const calls: string[][] = [];
    const out = '{"type":"s","data":["[{\\"id\\":7,\\"wm_class\\":\\"com.microsoft.VSCode\\",\\"title\\":\\"a - ws - Visual Studio Code\\"}]"]}';
    const r = new WindowCallsRaiser(async (cmd, args) => { calls.push([cmd, ...args]); return out; });
    expect(await r.list()).toEqual([{ id: 7, wmClass: 'com.microsoft.VSCode', title: 'a - ws - Visual Studio Code' }]);
    expect(calls[0]).toEqual(['busctl', '--user', '--json=short', 'call', 'org.gnome.Shell',
      '/org/gnome/Shell/Extensions/Windows', 'org.gnome.Shell.Extensions.Windows', 'List']);
  });
  it("activate passes 'u', '7'", async () => {
    const calls: string[][] = [];
    const r = new WindowCallsRaiser(async (cmd, args) => { calls.push([cmd, ...args]); return ''; });
    await r.activate(7);
    expect(calls[0].slice(-3)).toEqual(['Activate', 'u', '7']);
  });
});

describe('matchVsCode', () => {
  const vs = 'com.microsoft.VSCode';
  it('matches bare and dirty-prefixed titles', () => {
    expect(matchVsCode([w(1, vs, 'ws - Visual Studio Code')], 'ws')).toMatchObject({ id: 1 });
    expect(matchVsCode([w(2, vs, '● file.md - ws - Visual Studio Code')], 'ws')).toMatchObject({ id: 2 });
  });
  it('does not match a longer workspace name', () => {
    expect(matchVsCode([w(1, vs, 'ws-other - Visual Studio Code')], 'ws')).toBe('none');
  });
  it('ambiguous and none', () => {
    expect(matchVsCode([w(1, vs, 'ws - Visual Studio Code'), w(2, vs, 'f - ws - Visual Studio Code')], 'ws')).toBe('ambiguous');
    expect(matchVsCode([], 'ws')).toBe('none');
  });
  it('review focus 5: workspace name with spaces and a quote', () => {
    const name = 'my "odd" ws';
    expect(matchVsCode([w(3, vs, `x.ts - ${name} - Visual Studio Code`), w(4, vs, 'other - Visual Studio Code')], name))
      .toMatchObject({ id: 3 });
  });
});

describe('matchTerminal', () => {
  it('matches terminal windows containing the folder', () => {
    const wins = [w(1, 'gnome-terminal-server', 'ben@h: ~/proj/a'), w(2, 'Slack', 'proj/a')];
    expect(matchTerminal(wins, 'proj/a')).toMatchObject({ id: 1 });
    expect(matchTerminal(wins, 'zzz')).toBe('none');
    expect(matchTerminal([...wins, w(3, 'Gnome-terminal', 'proj/a')], 'proj/a')).toBe('ambiguous');
  });
});
