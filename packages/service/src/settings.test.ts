import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Check } from './checks.js';
import { loadConfig, type Config } from './config.js';
import { Settings, type SettingsDeps } from './settings.js';

let home: string;
let file: string;
let running: Config;
const ok = (id: string): Check => ({ id, status: 'ok', text: 'fine' });

function make(over: Partial<SettingsDeps> = {}): Settings {
  return new Settings({
    env: {}, home, running,
    isDir: p => existsSync(p),
    hooks: c => c.configDirs.map(d => ok(`hooks:${d}`)),
    hookScripts: () => ok('hook-scripts'),
    ...over,
  });
}
const write = (text: string): void => { mkdirSync(join(home, '.config/0v5rvi5w'), { recursive: true }); writeFileSync(file, text); };
const read = (): any => JSON.parse(readFileSync(file, 'utf8'));
const dir = (name: string): string => { const p = join(home, name); mkdirSync(p, { recursive: true }); return p; };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'settings-'));
  file = join(home, '.config/0v5rvi5w/config.json');
  running = loadConfig({}, home);
});

describe('Settings.view', () => {
  it('shows the defaults when there is no file', () => {
    expect(make().view()).toEqual({
      values: { defaultWorkspace: '', configDirs: ['~/.claude', '~/.claude-personal'], port: 4777 },
      runningPort: 4777, notes: [],
    });
  });

  it('shows folders under home in ~ form', () => {
    write(JSON.stringify({ configDirs: [join(home, 'a'), '/elsewhere', home], defaultWorkspace: join(home, 'w') }));
    expect(make().view().values).toEqual({ defaultWorkspace: '~/w', configDirs: ['~/a', '/elsewhere', '~'], port: 4777 });
  });
});

describe('Settings.save', () => {
  it('writes the three entries and keeps unknown ones', () => {
    dir('c1'); dir('w');
    write(JSON.stringify({ voice: { engine: 'x' }, port: 1 }));
    const r = make().save({ port: 4780, configDirs: ['~/c1'], defaultWorkspace: '~/w' });
    expect(r.ok).toBe(true);
    expect(read()).toEqual({ voice: { engine: 'x' }, port: 4780, configDirs: ['~/c1'], defaultWorkspace: '~/w' });
    expect(readFileSync(file, 'utf8').endsWith('}\n')).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('\n  "port": 4780');
  });

  it('creates the file and its folder when missing', () => {
    dir('c1');
    expect(make().save({ port: 4777, configDirs: ['~/c1'], defaultWorkspace: '' }).ok).toBe(true);
    expect(read()).toEqual({ port: 4777, configDirs: ['~/c1'] });
  });

  it('leaves defaultWorkspace out when it is empty', () => {
    dir('c1');
    write(JSON.stringify({ defaultWorkspace: '~/old' }));
    make().save({ port: 4777, configDirs: ['~/c1'], defaultWorkspace: '' });
    expect('defaultWorkspace' in read()).toBe(false);
  });

  it.each(['{ broken', '[]', '"text"', 'null'])('refuses a file that is not a JSON object and leaves its bytes alone: %s', text => {
    dir('c1');
    write(text);
    expect(make().save({ port: 4777, configDirs: ['~/c1'], defaultWorkspace: '' }))
      .toEqual({ ok: false, field: 'file', reason: 'config.json is not a JSON object; repair it by hand' });
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it.each([0, 65536, 1.5, '4777', null])('refuses port %s', port => {
    dir('c1');
    expect(make().save({ port, configDirs: ['~/c1'], defaultWorkspace: '' }))
      .toEqual({ ok: false, field: 'port', reason: 'port must be a whole number from 1 to 65535' });
  });

  it('refuses a config folder that does not exist, naming it', () => {
    dir('c1');
    expect(make().save({ port: 4777, configDirs: ['~/c1', '~/nope'], defaultWorkspace: '' }))
      .toEqual({ ok: false, field: 'configDirs', dir: '~/nope', reason: 'not an existing folder' });
  });

  it('refuses a default workspace that does not exist', () => {
    dir('c1');
    expect(make().save({ port: 4777, configDirs: ['~/c1'], defaultWorkspace: '~/nope' }))
      .toEqual({ ok: false, field: 'defaultWorkspace', reason: 'not an existing folder' });
  });

  it('refuses an empty folder list', () => {
    expect(make().save({ port: 4777, configDirs: [], defaultWorkspace: '' }))
      .toEqual({ ok: false, field: 'configDirs', reason: 'at least one config folder is needed' });
  });

  it('treats ~/x, ~/x/ and the absolute path as one folder', () => {
    const abs = dir('x');
    for (const pair of [['~/x', '~/x/'], ['~/x', abs], [abs + '/', '~/x']]) {
      expect(make().save({ port: 4777, configDirs: pair, defaultWorkspace: '' }))
        .toEqual({ ok: false, field: 'configDirs', dir: pair[1], reason: 'listed twice' });
    }
  });

  it('writes folders without their trailing slashes', () => {
    dir('x'); dir('w');
    make().save({ port: 4777, configDirs: ['~/x//'], defaultWorkspace: '~/w/' });
    expect(read()).toEqual({ port: 4777, configDirs: ['~/x'], defaultWorkspace: '~/w' });
  });

  it.each([undefined, null, 'x', {}, { port: 4777, configDirs: [1], defaultWorkspace: '' }, { port: 4777, configDirs: ['~'], defaultWorkspace: 3 }, { port: 4777, configDirs: 'x', defaultWorkspace: '' }])(
    'refuses a body of the wrong shape: %j', body => {
      const r = make().save(body);
      expect(r.ok).toBe(false);
      expect(existsSync(file)).toBe(false);
    });

  it('a refused save writes nothing and changes nothing in the running config', () => {
    dir('c1');
    write('{"port":4777}');
    const before = structuredClone(running);
    const onApplied = vi.fn();
    make({ onApplied }).save({ port: 4777, configDirs: ['~/c1', '~/nope'], defaultWorkspace: '' });
    expect(readFileSync(file, 'utf8')).toBe('{"port":4777}');
    expect(running).toEqual(before);
    expect(onApplied).not.toHaveBeenCalled();
  });

  it('updates the running folders and default workspace, not the running port', () => {
    const c1 = dir('c1'); const w = dir('w');
    const onApplied = vi.fn();
    const s = make({ onApplied });
    const r = s.save({ port: 4780, configDirs: ['~/c1'], defaultWorkspace: '~/w' });
    expect(running.configDirs).toEqual([c1]);
    expect(running.defaultWorkspace).toBe(w);
    expect(running.port).toBe(4777);
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ ok: true, view: s.view() });
    s.save({ port: 4780, configDirs: ['~/c1'], defaultWorkspace: '' });
    expect('defaultWorkspace' in running).toBe(false);
  });
});

describe('review fixes', () => {
  it('a folder that was already saved may be missing: only new folders must exist', () => {
    dir('.claude'); dir('w');
    // no file: the defaults list ~/.claude-personal, which does not exist here
    const r = make().save({ port: 4777, configDirs: ['~/.claude', '~/.claude-personal'], defaultWorkspace: '~/w' });
    expect(r.ok).toBe(true);
    expect(read()).toEqual({ port: 4777, configDirs: ['~/.claude', '~/.claude-personal'], defaultWorkspace: '~/w' });
  });

  it('a default workspace that was already saved may be missing', () => {
    dir('c1');
    write(JSON.stringify({ configDirs: ['~/c1'], defaultWorkspace: '~/gone' }));
    expect(make().save({ port: 4780, configDirs: ['~/c1'], defaultWorkspace: '~/gone' }).ok).toBe(true);
  });

  it('writes through a symlinked config file and keeps the link', () => {
    dir('c1'); dir('dotfiles');
    const target = join(home, 'dotfiles/config.json');
    writeFileSync(target, '{"keep":1}');
    mkdirSync(join(home, '.config/0v5rvi5w'), { recursive: true });
    symlinkSync(target, file);
    expect(make().save({ port: 4780, configDirs: ['~/c1'], defaultWorkspace: '' }).ok).toBe(true);
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ keep: 1, port: 4780, configDirs: ['~/c1'] });
  });

  it('keeps the mode of the config file', () => {
    dir('c1');
    write('{}');
    chmodSync(file, 0o600);
    make().save({ port: 4780, configDirs: ['~/c1'], defaultWorkspace: '' });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('one folder reached through a symlink or a /./ path is listed twice', () => {
    const abs = dir('x');
    symlinkSync(abs, join(home, 'link'));
    for (const second of ['~/link', `${home}/./x`]) {
      expect(make().save({ port: 4777, configDirs: ['~/x', second], defaultWorkspace: '' }))
        .toEqual({ ok: false, field: 'configDirs', dir: second, reason: 'listed twice' });
    }
  });

  it('says so when the file was edited by hand and the service does not use it yet', () => {
    dir('two'); dir('w');
    write(JSON.stringify({ configDirs: ['~/.claude', '~/two'], defaultWorkspace: '~/w' }));
    const notes = make().view().notes;
    expect(notes).toContainEqual({ field: 'configDirs', text: 'changed in the file: restart the service to apply' });
    expect(notes).toContainEqual({ field: 'defaultWorkspace', text: 'changed in the file: restart the service to apply' });
  });

  it('has no such note after a save', () => {
    dir('two');
    const r = make().save({ port: 4777, configDirs: ['~/two'], defaultWorkspace: '' });
    expect(r.ok && r.view.notes).toEqual([]);
  });
});

describe('Settings notes', () => {
  it('a folder whose hooks check fails gets the folder note', () => {
    const c1 = dir('c1');
    write(JSON.stringify({ configDirs: [c1, '/elsewhere'] })); running = loadConfig({}, home);
    const hooks = (c: Config): Check[] => [
      { id: `hooks:${c.configDirs[0]}`, status: 'fail', text: 'hooks are missing or out of date in ~/c1', fix: '0v5rvi5w install' },
      ok(`hooks:${c.configDirs[1]}`),
    ];
    expect(make({ hooks }).view().notes).toEqual([{ field: 'configDirs', dir: '~/c1', text: 'hooks missing: run `0v5rvi5w install`' }]);
  });

  it('a folder whose settings cannot be read gets the check text', () => {
    const c1 = dir('c1');
    write(JSON.stringify({ configDirs: [c1] })); running = loadConfig({}, home);
    const hooks = (): Check[] => [{ id: `hooks:${c1}`, status: 'fail', text: 'settings.json is not valid JSON (x)', fix: 'repair it, then run 0v5rvi5w install' }];
    expect(make({ hooks }).view().notes).toEqual([{ field: 'configDirs', dir: '~/c1', text: 'settings.json is not valid JSON (x)' }]);
  });

  it('the hooks check is asked about the saved configuration', () => {
    const c1 = dir('c1');
    write(JSON.stringify({ configDirs: [c1] })); running = loadConfig({}, home);
    const hooks = vi.fn((): Check[] => []);
    make({ hooks }).view();
    expect((hooks.mock.calls[0] as unknown as [Config])[0].configDirs).toEqual([c1]);
  });

  it('a saved port other than the running one gets the "running on" note', () => {
    write(JSON.stringify({ port: 4780 }));
    const hookScripts = vi.fn((): Check => ({ id: 'hook-scripts', status: 'fail', text: 'stale' }));
    const v = make({ hookScripts }).view();
    expect(v.values.port).toBe(4780);
    expect(v.notes).toEqual([{ field: 'port', text: 'running on 4777: run `0v5rvi5w install` to apply' }]);
  });

  it('stale hook scripts get their note when the ports agree', () => {
    const hookScripts = vi.fn((): Check => ({ id: 'hook-scripts', status: 'fail', text: 'stale' }));
    expect(make({ hookScripts }).view().notes).toEqual([{ field: 'port', text: 'hook scripts are out of date: run `0v5rvi5w install`' }]);
    expect(hookScripts).toHaveBeenCalledWith(4777);
  });
});
