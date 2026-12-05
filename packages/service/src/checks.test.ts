import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkClaude, checkCode, checkCommand, checkDesktop, checkHooks, checkHookScripts, checkNode, checkProgram, checkTmux, checkWindowCalls, appDirsFor, findCode, formatCheck, serviceChecks, tmuxFix, type Probe,
} from './checks.js';
import type { Config } from './config.js';
import { paths } from './install/plan.js';
import { addHooks } from './install/settings.js';
import type { Layout } from './locate.js';
import { MIN_NODE_MAJOR, MIN_TMUX } from './minimums.js';

let root: string, bin: string, home: string;
const exe = (name: string, dir = bin): string => {
  const p = join(dir, name); writeFileSync(p, '#!/bin/sh\n'); chmodSync(p, 0o755); return p;
};
const probe = (stdout: string | Error = '', env: NodeJS.ProcessEnv = { PATH: bin }): Probe => ({
  env, nodeVersion: '20.11.0',
  exec: async () => { if (stdout instanceof Error) throw stdout; return { stdout }; },
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'checks-'));
  bin = join(root, 'bin'); home = join(root, 'home');
  mkdirSync(bin); mkdirSync(home);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('checkNode', () => {
  it('is ok at or above the minimum', () => {
    expect(checkNode(`${MIN_NODE_MAJOR}.11.0`)).toEqual({
      id: 'node', status: 'ok', text: `Node ${MIN_NODE_MAJOR}.11.0 (needs ${MIN_NODE_MAJOR} or newer)`,
    });
    expect(checkNode('99.0.0').status).toBe('ok');
  });
  it('fails below the minimum, with the fix', () => {
    const c = checkNode(`${MIN_NODE_MAJOR - 1}.19.1`);
    expect(c.status).toBe('fail');
    expect(c.text).toBe(`Node ${MIN_NODE_MAJOR - 1}.19.1 is too old (needs ${MIN_NODE_MAJOR} or newer)`);
    expect(c.fix).toBe(`install Node ${MIN_NODE_MAJOR} or newer`);
  });
});

describe('checkTmux', () => {
  const min = MIN_TMUX.join('.');
  it('is ok when found and new enough', async () => {
    const p = exe('tmux');
    expect(await checkTmux(probe('tmux 3.4\n'))).toEqual({ id: 'tmux', status: 'ok', text: `tmux 3.4 at ${p}`, path: p });
  });
  it('accepts a letter suffix and a next- prefix', async () => {
    exe('tmux');
    expect((await checkTmux(probe(`tmux ${min}a\n`))).status).toBe('ok');
    expect((await checkTmux(probe('tmux next-3.5\n'))).status).toBe('ok');
  });
  it('warns about a version below the minimum, and still reports the path', async () => {
    const p = exe('tmux');
    const c = await checkTmux(probe('tmux 2.6\n'));
    expect(c.status).toBe('warn');
    expect(c.text).toBe(`tmux 2.6 at ${p} is older than ${min}, the oldest version tested`);
    expect(c.path).toBe(p);
  });
  it('never throws on a version it cannot read', async () => {
    const p = exe('tmux');
    for (const out of ['tmux master\n', '', new Error('boom')]) {
      expect(await checkTmux(probe(out))).toEqual({ id: 'tmux', status: 'ok', text: `tmux at ${p} (version unknown)`, path: p });
    }
  });
  it('warns with the fix when tmux is missing', async () => {
    expect(await checkTmux(probe())).toEqual({
      id: 'tmux', status: 'warn', text: 'tmux not found: sessions in a plain terminal get no prompt box', fix: 'sudo apt install tmux',
    });
  });
  it('honours OVERVIEW_TMUX like the service does', async () => {
    const pinned = exe('tmux', home);
    exe('tmux');
    expect((await checkTmux(probe('tmux 3.4', { PATH: bin, OVERVIEW_TMUX: pinned }))).path).toBe(pinned);
  });
});

describe('checkProgram', () => {
  it('is ok with the path when found', () => {
    const p = exe('zenity');
    expect(checkProgram('zenity', probe())).toEqual({ id: 'zenity', status: 'ok', text: `zenity at ${p}`, path: p });
  });
  it('a missing curl is a fail: the hook scripts post with it', () => {
    expect(checkProgram('curl', probe())).toEqual({
      id: 'curl', status: 'fail',
      text: 'curl not found: the hooks cannot reach the service, so sessions update late and requests cannot be answered from the panel',
      fix: 'sudo apt install curl',
    });
    const p = exe('curl');
    expect(checkProgram('curl', probe())).toEqual({ id: 'curl', status: 'ok', text: `curl at ${p}`, path: p });
  });
  it('warns with what stops working and the fix', () => {
    expect(checkProgram('code', probe())).toEqual({
      id: 'code', status: 'warn', text: 'code not found: the VS Code extension cannot be installed',
      fix: 'install VS Code and make sure "code" is on the PATH',
    });
    expect(checkProgram('gnome-terminal', probe())).toEqual({
      id: 'gnome-terminal', status: 'warn', text: 'gnome-terminal not found: "New session" and "Resume…" cannot open a terminal',
      fix: 'sudo apt install gnome-terminal',
    });
    expect(checkProgram('zenity', probe())).toEqual({
      id: 'zenity', status: 'warn', text: 'zenity not found: "New session" cannot ask for a folder', fix: 'sudo apt install zenity',
    });
  });
});

describe('checkDesktop', () => {
  const d = (desktop?: string, type?: string) => checkDesktop(probe('', { PATH: bin, XDG_CURRENT_DESKTOP: desktop, XDG_SESSION_TYPE: type }));
  it('GNOME on Wayland is ok, whatever the case and the other elements', () => {
    for (const name of ['GNOME', 'ubuntu:GNOME', 'gnome', 'GNOME-Classic:GNOME']) {
      expect(d(name, 'wayland')).toEqual({ id: 'desktop', status: 'ok', text: 'desktop: GNOME on Wayland' });
    }
  });
  it('another desktop is a warn that names it and points to the issue', () => {
    expect(d('MATE', 'x11')).toEqual({
      id: 'desktop', status: 'warn',
      text: 'desktop MATE on x11 is not supported (only GNOME on Wayland): Jump, "New session" and "Resume…" will not work',
      fix: 'support for other desktops is tracked in https://github.com/slashben/0v5rvi5w/issues/50',
    });
  });
  it('GNOME on X11 and a non-GNOME desktop with no session type are not supported', () => {
    expect(d('ubuntu:GNOME', 'x11').text).toContain('desktop ubuntu:GNOME on x11 is not supported');
    expect(d('MATE').text).toContain('desktop MATE on an unknown session type is not supported');
    expect(d(undefined, 'tty').text).toContain('desktop an unknown desktop on tty is not supported');
  });
  it('nothing set, or only one variable and it fits: no desktop session here', () => {
    for (const c of [d(), d('', ''), d('GNOME'), d(undefined, 'wayland')]) {
      expect(c).toEqual({
        id: 'desktop', status: 'warn', text: 'no desktop session here: cannot tell whether this desktop is supported',
        fix: 'run 0v5rvi5w doctor in a terminal on the desktop',
      });
    }
  });
});

describe('gnome-terminal that is another terminal', () => {
  const p = (realpath: (s: string) => string): Probe => ({ ...probe(), realpath });
  it('warns when it resolves to another program', () => {
    const path = exe('gnome-terminal');
    expect(checkProgram('gnome-terminal', p(() => '/usr/bin/mate-terminal'))).toEqual({
      id: 'gnome-terminal', status: 'warn', path,
      text: `gnome-terminal at ${path} is /usr/bin/mate-terminal, not GNOME Terminal: "New session" and "Resume…" cannot open a terminal`,
      fix: 'install GNOME Terminal (sudo apt install gnome-terminal) and make sure it comes first on the PATH',
    });
  });
  it('is ok for itself, for a name that starts with gnome-terminal, without a resolver, and when resolving throws', () => {
    const path = exe('gnome-terminal');
    const ok = { id: 'gnome-terminal', status: 'ok', text: `gnome-terminal at ${path}`, path };
    expect(checkProgram('gnome-terminal', p(s => s))).toEqual(ok);
    expect(checkProgram('gnome-terminal', p(() => '/usr/bin/gnome-terminal.real'))).toEqual(ok);
    expect(checkProgram('gnome-terminal', probe())).toEqual(ok);
    expect(checkProgram('gnome-terminal', p(() => { throw new Error('ELOOP'); }))).toEqual(ok);
  });
  it('other programs are never resolved', () => {
    exe('zenity');
    expect(checkProgram('zenity', p(() => '/usr/bin/other')).status).toBe('ok');
  });
});

describe('checkWindowCalls', () => {
  it('is ok when the extension is ACTIVE', async () => {
    expect(await checkWindowCalls(probe('  State: ACTIVE\n'))).toEqual({ id: 'window-calls', status: 'ok', text: 'Window Calls extension is active' });
  });
  const gnome = (info: string | Error, list: string | Error): Probe => ({
    env: { PATH: bin }, nodeVersion: '20.11.0',
    exec: async (_cmd, args) => { const r = args[0] === 'info' ? info : list; if (r instanceof Error) throw r; return { stdout: r }; },
  });
  it('not installed (GNOME answers, and does not list it): the fix is the command that makes GNOME offer to install it', async () => {
    const c = await checkWindowCalls(gnome(new Error('exit 2'), 'ubuntu-dock@ubuntu.com\n'));
    expect(c.status).toBe('warn');
    expect(c.text).toBe('Window Calls extension is not installed: jumping to windows will not work');
    expect(c.fix).toBe('run `gdbus call --session --timeout 120 --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Extensions.InstallRemoteExtension window-calls@domandoman.xyz` once and choose Install in the dialog that GNOME shows');
  });
  it('GNOME cannot be asked (no desktop session here): says so, and does not tell the user to install', async () => {
    const c = await checkWindowCalls(gnome(new Error('no bus'), new Error('no bus')));
    expect(c.status).toBe('warn');
    expect(c.text).toBe('could not ask GNOME about the Window Calls extension: jumping to windows may not work');
    expect(c.fix).toBe('run 0v5rvi5w doctor in a terminal on the GNOME desktop');
  });
  it('installed but not active: the fix is to enable it', async () => {
    const c = await checkWindowCalls(probe('  State: INACTIVE\n'));
    expect(c.status).toBe('warn');
    expect(c.text).toBe('Window Calls extension is not active: jumping to windows will not work');
    expect(c.fix).toBe('run `gnome-extensions enable window-calls@domandoman.xyz`. If it is still not active, log out and back in');
  });
  it('installed but failed to start: only a new login clears that', async () => {
    const c = await checkWindowCalls(probe('  Enabled: Yes\n  State: ERROR\n'));
    expect(c.status).toBe('warn');
    expect(c.text).toBe('Window Calls extension failed to start: jumping to windows will not work');
    expect(c.fix).toBe('log out and back in');
  });
});

describe('checkHooks', () => {
  const config = (dirs: string[]): Config => ({ configDirs: dirs, port: 4999, stateDir: join(home, 'state') });
  const dir = (name: string, settings?: unknown): string => {
    const d = join(root, name); mkdirSync(d);
    if (settings !== undefined) writeFileSync(join(d, 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
    return d;
  };
  it('is ok when install would change nothing', () => {
    const p = paths(home);
    const d = dir('a', addHooks({ model: 'x' }, p.hook, p.ask));
    expect(checkHooks(config([d]), home)).toEqual([{ id: `hooks:${d}`, status: 'ok', text: `hooks in ${d}` }]);
  });
  it('fails for no settings file, no hooks, and hooks of another home', () => {
    const other = paths(join(root, 'elsewhere'));
    const dirs = [dir('none'), dir('empty', { model: 'x' }), dir('other', addHooks({}, other.hook, other.ask))];
    const out = checkHooks(config(dirs), home);
    expect(out.map(c => c.status)).toEqual(['fail', 'fail', 'fail']);
    expect(out[0]).toEqual({ id: `hooks:${dirs[0]}`, status: 'fail', text: `hooks are missing or out of date in ${dirs[0]}`, fix: '0v5rvi5w install' });
  });
  it('fails for invalid JSON with a fix that names the file', () => {
    const d = dir('bad', '{nope');
    const [c] = checkHooks(config([d]), home);
    expect(c.status).toBe('fail');
    expect(c.fix).toBe(`repair ${join(d, 'settings.json')}, then run 0v5rvi5w install`);
  });
  it('gives no line for a configured folder that does not exist', () => {
    expect(checkHooks(config([join(root, 'missing')]), home)).toEqual([]);
  });
  it('shortens the home folder to ~', () => {
    const p = paths(home);
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(addHooks({}, p.hook, p.ask)));
    expect(checkHooks(config([join(home, '.claude')]), home)[0].text).toBe('hooks in ~/.claude');
  });
});

describe('checkHookScripts', () => {
  let assets: string;
  const installScripts = (port: number): void => {
    const p = paths(home);
    mkdirSync(join(home, '.local/share/0v5rvi5w'), { recursive: true });
    for (const [file, name] of [[p.hook, 'hook.sh'], [p.ask, 'ask.sh']] as const) {
      writeFileSync(file, `#!/bin/sh\n# ${name} posts to __PORT__\n`.replace('__PORT__', String(port))); chmodSync(file, 0o755);
    }
  };
  beforeEach(() => {
    assets = join(root, 'assets'); mkdirSync(assets);
    for (const name of ['hook.sh', 'ask.sh']) writeFileSync(join(assets, name), `#!/bin/sh\n# ${name} posts to __PORT__\n`);
  });
  it('is ok when both scripts are what install would write for this port', () => {
    installScripts(4999);
    expect(checkHookScripts(4999, home, assets)).toEqual({ id: 'hook-scripts', status: 'ok', text: 'hook scripts in ~/.local/share/0v5rvi5w post to port 4999' });
  });
  it('fails when the scripts post to another port', () => {
    installScripts(4777);
    expect(checkHookScripts(4999, home, assets)).toEqual({
      id: 'hook-scripts', status: 'fail', text: 'hook scripts in ~/.local/share/0v5rvi5w are missing or out of date (the service port is 4999)', fix: '0v5rvi5w install',
    });
  });
  it('fails when a script is missing, not executable, or the packaged copy cannot be read', () => {
    expect(checkHookScripts(4999, home, assets).status).toBe('fail');
    installScripts(4999);
    chmodSync(paths(home).ask, 0o644);
    expect(checkHookScripts(4999, home, assets).status).toBe('fail');
    chmodSync(paths(home).ask, 0o755);
    expect(checkHookScripts(4999, home, join(root, 'no-assets')).status).toBe('fail');
  });
});

describe('checkCommand', () => {
  const layout = (over: Partial<Layout>): Layout => ({
    root: join(root, 'p/lib/node_modules/0v5rvi5w'), packaged: true, version: '0.1.0',
    assetsDir: '', webDir: '', vsixDir: '', cliJs: '', ...over,
  });
  it('is skipped in a repo checkout', () => {
    expect(checkCommand(layout({ packaged: false }), { PATH: bin })).toBeUndefined();
  });
  it('is ok when 0v5rvi5w resolves', () => {
    const p = exe('0v5rvi5w');
    expect(checkCommand(layout({}), { PATH: bin })).toEqual({ id: 'command', status: 'ok', text: `0v5rvi5w command at ${p}`, path: p });
  });
  it('warns with the exact line to add', () => {
    expect(checkCommand(layout({}), { PATH: bin })).toEqual({
      id: 'command', status: 'warn', text: '0v5rvi5w is not on your PATH',
      fix: `add this line to your shell profile: export PATH="${join(root, 'p/bin')}:$PATH"`,
    });
  });
});

it('serviceChecks reports tmux, gnome-terminal, zenity and claude, in that order', async () => {
  expect((await serviceChecks(probe())).map(c => c.id)).toEqual(['tmux', 'gnome-terminal', 'zenity', 'claude']);
});

it('formatCheck pads the label and appends the fix', () => {
  expect(formatCheck({ id: 'a', status: 'fail', text: 'x', fix: 'y' })).toBe('FAIL  x. Fix: y');
  expect(formatCheck({ id: 'a', status: 'warn', text: 'x', fix: 'y' })).toBe('warn  x. Fix: y');
  expect(formatCheck({ id: 'a', status: 'ok', text: 'x' })).toBe('ok    x');
});

describe('macOS', () => {
  const mac = (env: NodeJS.ProcessEnv = { PATH: bin }): Probe => ({ ...probe('', env), platform: 'darwin' });
  const app = (dir: string): string => {
    const d = join(dir, 'Visual Studio Code.app/Contents/Resources/app/bin');
    mkdirSync(d, { recursive: true });
    return exe('code', d);
  };

  it('tmuxFix names the package manager of the platform', () => {
    expect(tmuxFix('darwin')).toBe('brew install tmux');
    expect(tmuxFix('linux')).toBe('sudo apt install tmux');
    expect(tmuxFix()).toBe('sudo apt install tmux');
  });
  it('a missing tmux is fixed with brew', async () => {
    expect((await checkTmux(mac())).fix).toBe('brew install tmux');
  });
  it('a missing curl has no apt in its fix', () => {
    expect(checkProgram('curl', mac())).toMatchObject({ status: 'fail', fix: 'curl is part of macOS: check that /usr/bin is on the PATH' });
  });
  it('findCode: PATH wins, then the copy inside the app, in the order of the app folders', () => {
    const apps = join(root, 'Applications'), userApps = join(home, 'Applications');
    expect(findCode({ PATH: bin }, home, 'darwin', [apps, userApps])).toBeUndefined();
    const inUser = app(userApps);
    expect(findCode({ PATH: bin }, home, 'darwin', [apps, userApps])).toBe(inUser);
    const inApps = app(apps);
    expect(findCode({ PATH: bin }, home, 'darwin', [apps, userApps])).toBe(inApps);
    const onPath = exe('code');
    expect(findCode({ PATH: bin }, home, 'darwin', [apps, userApps])).toBe(onPath);
  });
  it('the default app folders are /Applications, then ~/Applications', () => {
    expect(appDirsFor('/Users/alpha')).toEqual(['/Applications', '/Users/alpha/Applications']);
  });
  it('findCode: ignores the app on Linux and a copy that is not executable', () => {
    const apps = join(root, 'Applications');
    const p = app(apps);
    expect(findCode({ PATH: bin }, home, 'linux', [apps])).toBeUndefined();
    expect(findCode({ PATH: bin }, home, undefined, [apps])).toBeUndefined();
    chmodSync(p, 0o644);
    expect(findCode({ PATH: bin }, home, 'darwin', [apps])).toBeUndefined();
  });
  it('checkCode: ok with the copy inside the app; warn with a macOS fix', () => {
    const apps = join(root, 'Applications');
    expect(checkCode(mac(), home, [apps])).toEqual({
      id: 'code', status: 'warn', text: 'code not found: the VS Code extension cannot be installed', fix: 'install VS Code',
    });
    const p = app(apps);
    expect(checkCode(mac(), home, [apps])).toEqual({ id: 'code', status: 'ok', text: `code at ${p}`, path: p });
  });
  it('checkCode on Linux is the PATH check, as before', () => {
    const apps = join(root, 'Applications');
    app(apps);
    expect(checkCode(probe(), home, [apps])).toEqual(checkProgram('code', probe()));
    const p = exe('code');
    expect(checkCode(probe(), home, [apps])).toEqual({ id: 'code', status: 'ok', text: `code at ${p}`, path: p });
  });
  it('serviceChecks reports tmux and claude', async () => {
    expect((await serviceChecks(mac())).map(c => c.id)).toEqual(['tmux', 'claude']);
  });
});

it('a missing claude is a warning that says what will not work', () => {
  const c = checkClaude(probe());
  expect(c.status).toBe('warn');
  expect(c.text).toBe('claude not found: "New session" and "Resume…" cannot start Claude Code');
  expect(c.fix).toBe('install Claude Code (https://code.claude.com/docs/en/setup), then run 0v5rvi5w install');
});

it('claude is found through the path install recorded, when the PATH does not have it', () => {
  const recorded = join(root, 'claude'); writeFileSync(recorded, '#!/bin/sh\n'); chmodSync(recorded, 0o755);
  expect(checkClaude(probe('', { PATH: bin, OVERVIEW_CLAUDE_FOUND: recorded }))).toEqual({ id: 'claude', status: 'ok', text: `claude at ${recorded}`, path: recorded });
});
