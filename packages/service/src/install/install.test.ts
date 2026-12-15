import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import { locate, type Layout } from '../locate.js';
import { formatCheck, type Check } from '../checks.js';
import { findNode, install as installOn, uninstall as uninstallOn, type Exec, type InstallOpts } from './install.js';

// Everything outside the "macOS" block tests the systemd path, whatever machine the suite runs on.
const install = (c: Config, opts: InstallOpts = {}): Promise<string[]> => installOn(c, { platform: 'linux', ...opts });
const uninstall = (c: Config, opts: InstallOpts = {}): Promise<string[]> => uninstallOn(c, { platform: 'linux', ...opts });

let root: string, home: string, cfgA: string, cfgB: string, vsix: string, config: Config;
let calls: string[];
const exec: Exec = async (cmd, args) => {
  calls.push([cmd, ...args].join(' '));
  if (cmd === 'gnome-extensions') return { stdout: '  State: ACTIVE\n' };
  return { stdout: '' };
};
/** install with a stub report, so no test probes the real machine or the real service port. */
const inst = (c: Config, opts: InstallOpts = {}): Promise<string[]> => install(c, { report: async () => [], ...opts });
const tree = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? tree(join(d, e.name)) : [join(d, e.name)]));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'inst-'));
  home = join(root, 'home'); cfgA = join(root, 'a'); cfgB = join(root, 'b');
  mkdirSync(home); mkdirSync(cfgA); mkdirSync(cfgB);
  vsix = join(root, 'x.vsix'); writeFileSync(vsix, 'v');
  config = { configDirs: [cfgA, cfgB, join(root, 'missing')], port: 4999, stateDir: join(home, '.local/state/0v5rvi5w'), dataDir: join(home, '.local/share/0v5rvi5w'), voiceEngine: 'browser' };
  calls = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('install', () => {
  it('dryRun lists ask.sh and writes nothing', async () => {
    const one = { ...config, configDirs: [cfgA] };
    const before = tree(root);
    const actions = await inst(one, { dryRun: true, home, exec, vsixPath: vsix, tmuxPath: '/opt/tmux' });
    expect(actions).toHaveLength(5);
    expect(actions.some(a => a.includes('write') && a.includes('ask.sh'))).toBe(true);
    expect(tree(root)).toEqual(before);
    expect(calls).toEqual([]);
  });

  it('writes everything under the temp home and config dirs only', async () => {
    writeFileSync(join(cfgA, 'settings.json'), JSON.stringify({ model: 'x' }));
    writeFileSync(join(cfgB, 'settings.json'), '{ not json');
    const before = new Set(tree(root));
    const actions = await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    const added = tree(root).filter(f => !before.has(f));
    expect(added.sort()).toEqual([
      join(cfgA, 'settings.json.0v5rvi5w-bak'),
      join(home, '.config/systemd/user/0v5rvi5w.service'),
      join(home, '.local/share/0v5rvi5w/ask.sh'),
      join(home, '.local/share/0v5rvi5w/hook.sh'),
    ].sort());
    const hook = join(home, '.local/share/0v5rvi5w/hook.sh');
    expect(statSync(hook).mode & 0o777).toBe(0o755);
    expect(readFileSync(hook, 'utf8')).toContain(':4999/hook');
    expect(readFileSync(hook, 'utf8')).not.toContain('__PORT__');
    const s = JSON.parse(readFileSync(join(cfgA, 'settings.json'), 'utf8'));
    expect(s.model).toBe('x');
    expect(s.hooks.Stop[0].hooks[0].command).toBe(hook);
    expect(readFileSync(join(cfgB, 'settings.json'), 'utf8')).toBe('{ not json');
    expect(actions.some(a => /skip/i.test(a) && a.includes(cfgB))).toBe(true);
    expect(calls).toEqual([
      `code --install-extension ${vsix}`,
      'systemctl --user daemon-reload',
      'systemctl --user enable 0v5rvi5w',
      'systemctl --user restart 0v5rvi5w',
    ]);
    const unit = readFileSync(join(home, '.config/systemd/user/0v5rvi5w.service'), 'utf8');
    expect(unit).toContain(`ExecStart="${findNode()}" "`);
    expect(unit).toMatch(/dist\/cli\.js" serve/);
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('WantedBy=default.target');
  });

  it('does not back up a settings.json that already carries our hooks: it would not be the user\'s original', async () => {
    const one = { ...config, configDirs: [cfgA] };
    await inst(one, { home, exec, vsixPath: vsix, tmuxPath: null }); // creates settings.json: nothing to back up
    await inst(one, { home, exec, vsixPath: vsix, tmuxPath: null }); // an upgrade: the file now exists, with our hooks
    expect(existsSync(join(cfgA, 'settings.json.0v5rvi5w-bak'))).toBe(false);
  });

  it('backs up a file with an empty hooks object: it has none of ours', async () => {
    const one = { ...config, configDirs: [cfgA] };
    writeFileSync(join(cfgA, 'settings.json'), '{"hooks":{"Stop":[]},"x":1}');
    await inst(one, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(readFileSync(join(cfgA, 'settings.json.0v5rvi5w-bak'), 'utf8')).toBe('{"hooks":{"Stop":[]},"x":1}');
  });

  it('promises a backup only when it makes one', async () => {
    const one = { ...config, configDirs: [cfgA] };
    writeFileSync(join(cfgA, 'settings.json'), '{"x":1}');
    const first = await inst(one, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(first).toContain(`add hooks to ${join(cfgA, 'settings.json')} (backup at settings.json.0v5rvi5w-bak)`);
    const second = await inst(one, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(second).toContain(`add hooks to ${join(cfgA, 'settings.json')}`);
  });

  it('creates settings.json when the dir exists without one; keeps first backup', async () => {
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(existsSync(join(cfgA, 'settings.json'))).toBe(true);
    expect(existsSync(join(cfgA, 'settings.json.0v5rvi5w-bak'))).toBe(false);
    expect(existsSync(join(root, 'missing'))).toBe(false);
    writeFileSync(join(cfgA, 'settings.json.0v5rvi5w-bak'), 'orig');
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(readFileSync(join(cfgA, 'settings.json.0v5rvi5w-bak'), 'utf8')).toBe('orig');
  });

  it('fails before changing anything when the vsix is missing', async () => {
    await expect(install(config, { home, exec, vsixPath: join(root, 'nope.vsix') })).rejects.toThrow(/npm run package -w packages\/vscode-ext/);
    expect(tree(home)).toEqual([]);
    expect(calls).toEqual([]);
  });

  const report: Check[] = [
    { id: 'tmux', status: 'warn', text: 'tmux not found: sessions in a plain terminal get no prompt box', fix: 'sudo apt install tmux' },
    { id: 'service', status: 'fail', text: 'service is not running on port 4999' },
  ];
  it('ends with one formatted line per check; a fail line does not make install throw', async () => {
    const actions = await inst(config, { home, exec, vsixPath: vsix, report: async () => report });
    expect(actions.slice(-2)).toEqual(report.map(formatCheck));
    expect(actions.at(-1)).toBe('FAIL  service is not running on port 4999');
  });

  it('asks for the report after the restart, with dryRun false; with true in a dry run', async () => {
    const seen: Array<[boolean, number]> = [];
    const r = async (dry: boolean): Promise<Check[]> => { seen.push([dry, calls.length]); return []; };
    await inst(config, { home, exec, vsixPath: vsix, report: r });
    await inst(config, { home, exec, vsixPath: vsix, report: r, dryRun: true });
    expect(seen).toEqual([[false, 4], [true, 4]]);
  });

  it('no longer prints the ad hoc tmux and GNOME lines, and does not run gnome-extensions itself', async () => {
    const actions = await inst(config, { home, exec, vsixPath: vsix, tmuxPath: '/opt/tmux' });
    expect(actions.filter(a => /^tmux (found at|not found:)|GNOME extension/.test(a))).toEqual([]);
    expect(calls.some(c => c.startsWith('gnome-extensions'))).toBe(false);
  });

  it('onAction sees the report lines too', async () => {
    const seen: string[] = [];
    const actions = await inst(config, { home, exec, vsixPath: vsix, report: async () => report, onAction: l => seen.push(l) });
    expect(seen).toEqual(actions);
  });
});

describe('install fixes', () => {
  it('keeps 0600 on an existing settings.json and its backup; new settings.json is 0600', async () => {
    const f = join(cfgA, 'settings.json');
    writeFileSync(f, '{"env":{"T":"s"}}'); chmodSync(f, 0o600);
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(f + '.0v5rvi5w-bak').mode & 0o777).toBe(0o600);
    expect(statSync(join(cfgB, 'settings.json')).mode & 0o777).toBe(0o600);
    await uninstall(config, { home, exec });
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });

  it('a failing code step is a warning, install continues, onAction sees every line in order', async () => {
    writeFileSync(join(cfgA, 'settings.json'), '{}');
    const e: Exec = async (cmd, args) => { if (cmd === 'code') throw new Error('no code'); return exec(cmd, args); };
    const seen: string[] = [];
    const actions = await inst(config, { home, exec: e, vsixPath: vsix, onAction: l => seen.push(l) });
    expect(seen).toEqual(actions);
    expect(actions.some(a => a.includes(`add hooks to ${join(cfgA, 'settings.json')}`))).toBe(true);
    expect(actions.some(a => /warning/i.test(a) && a.includes('code --install-extension'))).toBe(true);
    expect(calls).toContain('systemctl --user restart 0v5rvi5w');
  });

  it('empty vsixDir rejects with the package hint and writes nothing', async () => {
    const dir = join(root, 'vs'); mkdirSync(dir);
    await expect(install(config, { home, exec, vsixDir: dir })).rejects.toThrow(/npm run package -w packages\/vscode-ext/);
    expect(tree(home)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('uses the .vsix found in vsixDir', async () => {
    const dir = join(root, 'vs'); mkdirSync(dir);
    writeFileSync(join(dir, 'a-1.vsix'), 'v');
    await inst(config, { home, exec, vsixDir: dir });
    expect(calls[0]).toBe(`code --install-extension ${join(dir, 'a-1.vsix')}`);
  });

  describe('packaged layout', () => {
    let pkg: string, packaged: Layout;
    beforeEach(() => {
      pkg = join(root, 'pkg');
      mkdirSync(join(pkg, 'assets'), { recursive: true }); mkdirSync(join(pkg, 'extension'));
      for (const f of ['hook.sh', 'ask.sh']) copyFileSync(join(locate().assetsDir, f), join(pkg, 'assets', f));
      writeFileSync(join(pkg, 'extension/0v5rvi5w.vsix'), 'v');
      packaged = {
        root: pkg, packaged: true, version: '0.1.0', assetsDir: join(pkg, 'assets'), webDir: join(pkg, 'web'),
        vsixDir: join(pkg, 'extension'), cliJs: join(pkg, 'dist/cli.js'),
      };
    });

    it('installs the bundled .vsix and points the unit at the package', async () => {
      await inst(config, { home, exec, layout: packaged, nodePath: '/usr/bin/node', tmuxPath: null });
      expect(calls).toContain(`code --install-extension ${join(pkg, 'extension/0v5rvi5w.vsix')}`);
      expect(readFileSync(join(home, '.config/systemd/user/0v5rvi5w.service'), 'utf8'))
        .toContain(`ExecStart="/usr/bin/node" "${join(pkg, 'dist/cli.js')}" serve`);
    });

    it('with no .vsix: says to reinstall and writes nothing', async () => {
      rmSync(join(pkg, 'extension/0v5rvi5w.vsix'));
      const before = tree(root);
      await expect(install(config, { home, exec, layout: packaged })).rejects.toThrow(/reinstall/i);
      await expect(install(config, { home, exec, layout: packaged })).rejects.not.toThrow(/npm run package/);
      expect(tree(root)).toEqual(before);
    });

    it('with a vsixPath that does not exist: says to reinstall', async () => {
      await expect(install(config, { home, exec, layout: packaged, vsixPath: join(root, 'nope.vsix') })).rejects.toThrow(/reinstall/i);
    });
  });

  it('skips a file whose hooks have an unexpected shape, untouched', async () => {
    const f = join(cfgA, 'settings.json');
    writeFileSync(f, '{"hooks":[]}');
    const actions = await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(readFileSync(f, 'utf8')).toBe('{"hooks":[]}');
    expect(existsSync(f + '.0v5rvi5w-bak')).toBe(false);
    expect(actions.some(a => /skipped/i.test(a) && /unexpected hooks shape/.test(a) && a.includes(cfgA))).toBe(true);
  });
});

describe('node path for the unit', () => {
  it('findNode returns the first node on PATH without resolving symlinks', () => {
    const real = join(root, 'cellar', 'node'); mkdirSync(join(root, 'cellar'));
    writeFileSync(real, '#!/bin/sh\n'); chmodSync(real, 0o755);
    const bin = join(root, 'bin'); mkdirSync(bin); symlinkSync(real, join(bin, 'node'));
    const noexec = join(root, 'noexec'); mkdirSync(noexec); writeFileSync(join(noexec, 'node'), ''); chmodSync(join(noexec, 'node'), 0o644);
    expect(findNode([join(root, 'empty'), noexec, bin].join(':'))).toBe(join(bin, 'node'));
    expect(findNode(join(root, 'empty'))).toBe(process.execPath);
  });

  it('writes ask.sh with the port and mode 0755', async () => {
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    const ask = join(home, '.local/share/0v5rvi5w/ask.sh');
    expect(statSync(ask).mode & 0o777).toBe(0o755);
    const text = readFileSync(ask, 'utf8');
    expect(text).toContain(':4999/ask');
    expect(text).not.toContain('__PORT__');
  });

  it('records the claude path in the unit; writes no OVERVIEW_CLAUDE_FOUND line when claude is missing', async () => {
    const unit = join(home, '.config/systemd/user/0v5rvi5w.service');
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null, claudePath: '/home/u/.local/bin/claude' });
    expect(readFileSync(unit, 'utf8')).toContain('Environment="OVERVIEW_CLAUDE_FOUND=/home/u/.local/bin/claude"\n');
    expect(readFileSync(unit, 'utf8')).not.toContain('PATH=');
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null, claudePath: null });
    expect(readFileSync(unit, 'utf8')).not.toContain('OVERVIEW_CLAUDE_FOUND');
  });

  it('doubles a percent sign in a recorded path, as systemd needs', async () => {
    const unit = join(home, '.config/systemd/user/0v5rvi5w.service');
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: '/opt/100%/tmux', claudePath: '/opt/100%/claude' });
    expect(readFileSync(unit, 'utf8')).toContain('Environment="OVERVIEW_CLAUDE_FOUND=/opt/100%%/claude"\n');
    expect(readFileSync(unit, 'utf8')).toContain('Environment="OVERVIEW_TMUX=/opt/100%%/tmux"\n');
  });

  it('leaves out a path that cannot be written inside the unit, and says so', async () => {
    const unit = join(home, '.config/systemd/user/0v5rvi5w.service');
    const actions = await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null, claudePath: '/a "b"/claude' });
    expect(readFileSync(unit, 'utf8')).not.toContain('OVERVIEW_CLAUDE_FOUND');
    expect(actions).toContain('warning: the path /a "b"/claude cannot be recorded for the service (it contains a quote, a backslash or a line break); the service will search its own PATH for claude');
  });

  it('records the tmux path in the unit; writes no OVERVIEW_TMUX line when tmux is missing', async () => {
    const unit = join(home, '.config/systemd/user/0v5rvi5w.service');
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: '/opt/tmux' });
    expect(readFileSync(unit, 'utf8')).toContain('Environment="OVERVIEW_TMUX=/opt/tmux"');
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(readFileSync(unit, 'utf8')).not.toContain('OVERVIEW_TMUX');
  });

  it('the unit file uses the given node path', async () => {
    await inst(config, { home, exec, vsixPath: vsix, nodePath: '/home/x/.linuxbrew/bin/node' });
    expect(readFileSync(join(home, '.config/systemd/user/0v5rvi5w.service'), 'utf8')).toContain('ExecStart="/home/x/.linuxbrew/bin/node" ');
  });
});

describe('uninstall', () => {
  it('reverses install, keeps the backup, and leaves foreign settings', async () => {
    writeFileSync(join(cfgA, 'settings.json'), JSON.stringify({ model: 'x' }));
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    calls = [];
    await uninstall(config, { home, exec });
    expect(JSON.parse(readFileSync(join(cfgA, 'settings.json'), 'utf8'))).toEqual({ model: 'x' });
    expect(existsSync(join(cfgA, 'settings.json.0v5rvi5w-bak'))).toBe(true);
    expect(existsSync(join(home, '.config/systemd/user/0v5rvi5w.service'))).toBe(false);
    expect(calls).toContain('code --uninstall-extension 0v5rvi5w.0v5rvi5w');
    expect(calls).toContain('systemctl --user disable --now 0v5rvi5w');
  });

  it('replaces hook.sh with a no-op stub (mode 755) instead of deleting it', async () => {
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    const actions = await uninstall(config, { home, exec });
    const hook = join(home, '.local/share/0v5rvi5w/hook.sh');
    expect(readFileSync(hook, 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    expect(statSync(hook).mode & 0o777).toBe(0o755);
    expect(actions.some(a => a.includes(hook) && /stub/.test(a))).toBe(true);
  });

  it('leaves ask.sh as a no-op stub and removes its hook entry', async () => {
    writeFileSync(join(cfgA, 'settings.json'), JSON.stringify({ model: 'x' }));
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(readFileSync(join(cfgA, 'settings.json'), 'utf8')).toContain('ask.sh');
    await uninstall(config, { home, exec });
    const ask = join(home, '.local/share/0v5rvi5w/ask.sh');
    expect(readFileSync(ask, 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    expect(statSync(ask).mode & 0o777).toBe(0o755);
    expect(JSON.parse(readFileSync(join(cfgA, 'settings.json'), 'utf8'))).toEqual({ model: 'x' });
  });

  it('dryRun changes nothing', async () => {
    await inst(config, { home, exec, vsixPath: vsix, tmuxPath: null });
    const before = tree(root).map(f => [f, readFileSync(f, 'utf8')]);
    calls = [];
    const actions = await uninstall(config, { dryRun: true, home, exec });
    expect(actions.length).toBeGreaterThanOrEqual(4);
    expect(tree(root).map(f => [f, readFileSync(f, 'utf8')])).toEqual(before);
    expect(calls).toEqual([]);
  });

  it('names the state folder it keeps and how to delete it', async () => {
    mkdirSync(config.stateDir, { recursive: true });
    writeFileSync(join(config.stateDir, 'colors.json'), '{}');
    const actions = await uninstall(config, { home, exec });
    expect(actions.at(-1)).toBe(`kept ${config.stateDir} (workspace colours, seen marks, event log). To delete it: rm -r "${config.stateDir}"`);
    expect(existsSync(join(config.stateDir, 'colors.json'))).toBe(true);
  });

  it('names the configured state folder, wherever it is, with the path quoted', async () => {
    const elsewhere = join(root, 'my state', '0v5rvi5w');
    mkdirSync(elsewhere, { recursive: true });
    const actions = await uninstall({ ...config, stateDir: elsewhere }, { dryRun: true, home, exec });
    expect(actions.at(-1)).toBe(`kept ${elsewhere} (workspace colours, seen marks, event log). To delete it: rm -r "${elsewhere}"`);
  });

  it('names the downloaded voice engine it keeps and how to delete it', async () => {
    const voice = join(config.dataDir, 'voice');
    mkdirSync(join(voice, 'model'), { recursive: true });
    mkdirSync(config.stateDir, { recursive: true });
    const actions = await uninstall(config, { home, exec });
    expect(actions.at(-2)).toBe(`kept ${voice} (the downloaded Nemotron voice engine). To delete it: rm -r "${voice}"`);
    expect(actions.at(-1)).toContain(`kept ${config.stateDir}`);
    expect(existsSync(join(voice, 'model'))).toBe(true);
  });

  it('says nothing about a voice engine that was never added', async () => {
    const actions = await uninstall(config, { home, exec });
    expect(actions.some(a => a.includes('voice'))).toBe(false);
  });

  it('says nothing about a state folder that does not exist', async () => {
    const actions = await uninstall(config, { home, exec });
    expect(actions.some(a => a.startsWith('kept '))).toBe(false);
  });
});

describe('uninstall and the backup', () => {
  it('says the backup is kept only when there is one', async () => {
    const one = { ...config, configDirs: [cfgA] };
    await inst(one, { home, exec, vsixPath: vsix, tmuxPath: null }); // creates settings.json: no backup
    expect(await uninstall(one, { home, exec })).toContain(`remove hooks from ${join(cfgA, 'settings.json')}`);
    writeFileSync(join(cfgB, 'settings.json'), '{"x":1}');
    const two = { ...config, configDirs: [cfgB] };
    await inst(two, { home, exec, vsixPath: vsix, tmuxPath: null });
    expect(await uninstall(two, { home, exec })).toContain(`remove hooks from ${join(cfgB, 'settings.json')} (backup kept at settings.json.0v5rvi5w-bak)`);
  });
});

describe('macOS', () => {
  const LABEL = 'io.github.slashben.0v5rvi5w';
  const mac = (over: InstallOpts = {}): InstallOpts => ({
    platform: 'darwin', uid: 777, home, vsixPath: vsix, tmuxPath: '/opt/homebrew/bin/tmux', claudePath: null, nodePath: '/opt/homebrew/bin/node',
    codePath: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code', sleep: async () => {}, portBusy: async () => false,
    // nothing is loaded: print fails
    exec: async (cmd, args) => { calls.push([cmd, ...args].join(' ')); if (args[0] === 'print') throw new Error('not loaded'); return { stdout: '' }; },
    ...over,
  });
  const plist = (): string => join(home, 'Library/LaunchAgents', `${LABEL}.plist`);
  it('install and uninstall as root are refused before anything is written; a dry run and Linux are not', async () => {
    const refusal = 'on macOS run this without sudo: the service belongs to your own login';
    await expect(installOn(config, { report: async () => [], ...mac({ uid: 0 }) })).rejects.toThrow(refusal);
    await expect(uninstallOn(config, mac({ uid: 0 }))).rejects.toThrow(refusal);
    expect(calls).toEqual([]);
    expect(existsSync(join(home, 'Library'))).toBe(false);
    expect(existsSync(join(home, '.local'))).toBe(false);
    await installOn(config, { report: async () => [], ...mac({ uid: 0, dryRun: true }) });
    await installOn(config, { report: async () => [], ...mac({ uid: 0, platform: 'linux', dryRun: true }) });
  });

  it('announces the permission prompt on macOS only, after the service step', async () => {
    const NOTE = 'note: the first jump or New session makes macOS ask whether "node" may control Terminal; allow it';
    const actions = await installOn({ ...config, configDirs: [cfgA] }, { report: async () => [], ...mac() });
    expect(actions.filter(a => a.startsWith('note:'))).toEqual([NOTE]);
    expect(actions.indexOf(NOTE)).toBeGreaterThan(actions.findIndex(a => a.includes('launchctl')));
    const dry = await installOn({ ...config, configDirs: [cfgA] }, { report: async () => [], ...mac({ dryRun: true }) });
    expect(dry).toContain(NOTE);
    const linux = await installOn({ ...config, configDirs: [cfgA] }, { report: async () => [], ...mac({ platform: 'linux' }) });
    expect(linux.some(a => a.startsWith('note:'))).toBe(false);
  });

  it('writes the agent instead of a systemd unit, and installs the extension with the code it was given', async () => {
    writeFileSync(join(cfgA, 'settings.json'), JSON.stringify({ model: 'x' }));
    const before = new Set(tree(root));
    const actions = await installOn({ ...config, configDirs: [cfgA] }, { report: async () => [], ...mac() });
    expect(tree(root).filter(f => !before.has(f)).sort()).toEqual([
      join(cfgA, 'settings.json.0v5rvi5w-bak'),
      plist(),
      join(home, '.local/share/0v5rvi5w/ask.sh'),
      join(home, '.local/share/0v5rvi5w/hook.sh'),
    ].sort());
    const text = readFileSync(plist(), 'utf8');
    expect(text).toContain(`<string>/opt/homebrew/bin/node</string><string>${locate().cliJs}</string><string>serve</string>`);
    expect(text).toContain('<key>OVERVIEW_TMUX</key><string>/opt/homebrew/bin/tmux</string>');
    expect(calls).toEqual([
      `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code --install-extension ${vsix}`,
      `launchctl bootout gui/777/${LABEL}`, `launchctl print gui/777/${LABEL}`, `launchctl enable gui/777/${LABEL}`,
      `launchctl bootstrap gui/777 ${plist()}`,
    ]);
    expect(actions.some(a => a.includes('systemctl'))).toBe(false);
    expect(actions).toContain(`run /Applications/Visual Studio Code.app/Contents/Resources/app/bin/code --install-extension ${vsix}`);
  });

  it('twice gives the same files', async () => {
    writeFileSync(join(cfgA, 'settings.json'), JSON.stringify({ model: 'x' }));
    const one = { ...config, configDirs: [cfgA] };
    await installOn(one, { report: async () => [], ...mac() });
    const first = tree(root).map(f => [f, readFileSync(f, 'utf8')]);
    await installOn(one, { report: async () => [], ...mac() });
    expect(tree(root).map(f => [f, readFileSync(f, 'utf8')])).toEqual(first);
  });

  it('dry run writes and runs nothing', async () => {
    const before = tree(root);
    const actions = await installOn(config, { report: async () => [], ...mac({ dryRun: true }) });
    expect(tree(root)).toEqual(before);
    expect(calls).toEqual([]);
    expect(actions.some(a => a.startsWith('would write') && a.includes(plist()))).toBe(true);
  });

  it('uninstall stops the agent, removes the plist and uninstalls the extension', async () => {
    writeFileSync(join(cfgA, 'settings.json'), JSON.stringify({ model: 'x' }));
    await installOn(config, { report: async () => [], ...mac() });
    calls = [];
    await uninstallOn(config, mac());
    expect(existsSync(plist())).toBe(false);
    expect(calls).toEqual([
      `launchctl bootout gui/777/${LABEL}`,
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code --uninstall-extension 0v5rvi5w.0v5rvi5w',
    ]);
    expect(JSON.parse(readFileSync(join(cfgA, 'settings.json'), 'utf8'))).toEqual({ model: 'x' });
  });
});
