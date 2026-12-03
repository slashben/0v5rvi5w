import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Exec } from './plan.js';
import { agentPath, createServiceManager, launchdPlist, type ManagerDeps } from './servicemanager.js';

const LABEL = 'io.github.slashben.0v5rvi5w';
const TARGET = `gui/777/${LABEL}`;
let root: string, home: string, calls: string[], lines: string[], sleeps: number[];
/** Per command word after `launchctl`: how many times it succeeds before failing (Infinity: always succeeds). */
let succeeds: Record<string, number>;
const exec: Exec = async (cmd, args) => {
  calls.push([cmd, ...args].join(' '));
  const left = succeeds[args[0]] ?? Infinity;
  // the shape execFile gives: the command on the first line, launchctl's own words after it
  if (left <= 0) throw new Error(`Command failed: ${cmd} ${args.join(' ')}\n\nBootstrap failed: 5: Input/output error\nTry re-running as root\n`);
  succeeds[args[0]] = left - 1;
  return { stdout: '' };
};
const deps = (over: Partial<ManagerDeps> = {}): ManagerDeps => ({
  home, exec, uid: 777, dry: false, emit: l => lines.push(l), sleep: async ms => { sleeps.push(ms); }, ...over,
});
const spec = { node: '/opt/homebrew/bin/node', cliJs: '/w/proj/dist/cli.js', tmux: '/opt/homebrew/bin/tmux' };
const plistFile = (): string => join(home, 'Library/LaunchAgents', `${LABEL}.plist`);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'svc-'));
  home = join(root, 'home'); mkdirSync(home);
  calls = []; lines = []; sleeps = [];
  succeeds = { print: 0 };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('launchdPlist', () => {
  it('runs node cli.js serve at load, restarts after a crash, with the fixed PATH, tmux and a log file', () => {
    const text = launchdPlist(spec, '/Users/alpha');
    expect(text).toContain(`<key>Label</key><string>${LABEL}</string>`);
    expect(text).toContain('<array><string>/opt/homebrew/bin/node</string><string>/w/proj/dist/cli.js</string><string>serve</string></array>');
    expect(text).toContain('<key>RunAtLoad</key><true/>');
    expect(text).toMatch(/<key>KeepAlive<\/key>\s*<dict><key>SuccessfulExit<\/key><false\/><\/dict>/);
    expect(text).toContain('<key>PATH</key><string>/Users/alpha/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/opt/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>');
    expect(text).toContain('<key>OVERVIEW_TMUX</key><string>/opt/homebrew/bin/tmux</string>');
    expect(text).toContain('<key>StandardOutPath</key><string>/Users/alpha/Library/Logs/0v5rvi5w.log</string>');
    expect(text).toContain('<key>StandardErrorPath</key><string>/Users/alpha/Library/Logs/0v5rvi5w.log</string>');
    expect(agentPath('/Users/alpha').split(':')[0]).toBe('/Users/alpha/.local/bin');
  });
  it('has no OVERVIEW_TMUX key without tmux', () => {
    expect(launchdPlist({ node: '/n', cliJs: '/c' }, '/Users/alpha')).not.toContain('OVERVIEW_TMUX');
  });
  it('escapes XML characters in paths', () => {
    const text = launchdPlist({ node: '/w/a&b <c>/node', cliJs: '/w/x y/cli.js', tmux: '/w/"q"/tmux' }, '/w/a&b <c>');
    expect(text).toContain('<string>/w/a&amp;b &lt;c&gt;/node</string>');
    expect(text).toContain('<string>/w/x y/cli.js</string>');
    expect(text).not.toMatch(/a&b/);
  });
  it.skipIf(!existsSync('/usr/bin/plutil'))('is a property list macOS accepts, and reads back the exact values', () => {
    const file = join(root, 'a.plist');
    writeFileSync(file, launchdPlist({ node: '/w/a&b <c>/node', cliJs: '/w/x y/cli.js', tmux: '/w/t' }, '/w/a&b <c>'));
    execFileSync('/usr/bin/plutil', ['-lint', file]);
    const json = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
    expect(json.ProgramArguments).toEqual(['/w/a&b <c>/node', '/w/x y/cli.js', 'serve']);
    expect(json.KeepAlive).toEqual({ SuccessfulExit: false });
    expect(json.RunAtLoad).toBe(true);
    expect(json.EnvironmentVariables.OVERVIEW_TMUX).toBe('/w/t');
    expect(json.StandardOutPath).toBe('/w/a&b <c>/Library/Logs/0v5rvi5w.log');
  });
});

describe('launchd install', () => {
  it('first install: writes the plist (0644), then bootout, print, enable, bootstrap; a failing bootout is not a warning', async () => {
    succeeds = { bootout: 0, print: 0 };
    await createServiceManager('darwin', deps()).install(spec);
    expect(readFileSync(plistFile(), 'utf8')).toBe(launchdPlist(spec, home));
    expect(statSync(plistFile()).mode & 0o777).toBe(0o644);
    expect(calls).toEqual([
      `launchctl bootout ${TARGET}`, `launchctl print ${TARGET}`, `launchctl enable ${TARGET}`,
      `launchctl bootstrap gui/777 ${plistFile()}`,
    ]);
    expect(lines).toEqual([`write ${plistFile()}, then launchctl bootout, enable and bootstrap ${LABEL}`]);
    expect(sleeps).toEqual([]);
  });
  it('waits until the old agent is gone before bootstrap', async () => {
    succeeds = { print: 2 };
    await createServiceManager('darwin', deps()).install(spec);
    expect(sleeps).toEqual([100, 100]);
    expect(calls.map(c => c.split(' ')[1])).toEqual(['bootout', 'print', 'print', 'print', 'enable', 'bootstrap']);
  });
  it('an agent that never goes away: gives up after 5 s and still bootstraps', async () => {
    succeeds = { bootstrap: 0 };
    await createServiceManager('darwin', deps()).install(spec);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(5000);
    expect(calls.at(-1)).toBe(`launchctl bootstrap gui/777 ${plistFile()}`);
    expect(lines.at(-1)).toContain('warning: bootstrap failed');
  });
  it('a failing bootstrap is one warning line with the first line of the error', async () => {
    succeeds = { print: 0, bootstrap: 0 };
    await createServiceManager('darwin', deps()).install(spec);
    expect(lines.at(-1)).toBe(`warning: bootstrap failed (launchctl bootstrap gui/777 ${plistFile()}): Bootstrap failed: 5: Input/output error`);
  });
  it('a port held by another program after the old agent is gone is one warning; the agent is still bootstrapped', async () => {
    const order: string[] = [];
    await createServiceManager('darwin', deps({ portBusy: async () => { order.push(calls.at(-1)!.split(' ')[1]); return true; } })).install(spec);
    expect(order).toEqual(['print']);
    expect(lines.at(-1)).toBe('warning: the port is held by another program (a `0v5rvi5w serve` started by hand?); stop it and the service starts within 10 seconds');
    expect(calls.at(-1)).toBe(`launchctl bootstrap gui/777 ${plistFile()}`);
  });
  it('a free port, and a dry run, give no port warning', async () => {
    await createServiceManager('darwin', deps({ portBusy: async () => false })).install(spec);
    await createServiceManager('darwin', deps({ dry: true, portBusy: async () => { throw new Error('not asked'); } })).install(spec);
    expect(lines.join('\n')).not.toContain('port');
  });
  it('dry run writes and runs nothing', async () => {
    await createServiceManager('darwin', deps({ dry: true })).install(spec);
    expect(lines).toEqual([`would write ${plistFile()}, then launchctl bootout, enable and bootstrap ${LABEL}`]);
    expect(existsSync(join(home, 'Library'))).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('launchd uninstall', () => {
  it('stops the agent and removes the plist', async () => {
    await createServiceManager('darwin', deps()).install(spec);
    calls = []; lines = [];
    await createServiceManager('darwin', deps()).uninstall();
    expect(calls).toEqual([`launchctl bootout ${TARGET}`]);
    expect(lines).toEqual([`run launchctl bootout ${TARGET}`, `remove ${plistFile()}`]);
    expect(existsSync(plistFile())).toBe(false);
  });
  it('dry run keeps the plist', async () => {
    await createServiceManager('darwin', deps()).install(spec);
    calls = []; lines = [];
    await createServiceManager('darwin', deps({ dry: true })).uninstall();
    expect(calls).toEqual([]);
    expect(lines).toEqual([`would run launchctl bootout ${TARGET}`, `would remove ${plistFile()}`]);
    expect(existsSync(plistFile())).toBe(true);
  });
});

it('any other platform gets systemd', async () => {
  await createServiceManager('linux', deps()).install(spec);
  expect(calls).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable 0v5rvi5w', 'systemctl --user restart 0v5rvi5w']);
  expect(readFileSync(join(home, '.config/systemd/user/0v5rvi5w.service'), 'utf8')).toContain('Environment="OVERVIEW_TMUX=/opt/homebrew/bin/tmux"');
});

it('uninstall warnings on macOS carry launchctl\'s reason too', async () => {
  succeeds = { bootout: 0 };
  await createServiceManager('darwin', deps()).uninstall();
  expect(lines).toContain('warning: stop service failed: Bootstrap failed: 5: Input/output error');
});
it('systemd warnings keep their text', async () => {
  succeeds = { '--user': 0 };
  await createServiceManager('linux', deps()).install(spec);
  expect(lines.at(-1)).toBe('warning: restart failed (systemctl --user restart 0v5rvi5w): Command failed: systemctl --user restart 0v5rvi5w');
});
it('systemd needs no user id', async () => {
  const { uid: _uid, ...noUid } = deps({ dry: true });
  await createServiceManager('linux', noUid).install(spec);
  expect(lines).toHaveLength(1);
});

it('records where claude was found, in the agent and in the unit', async () => {
  const withClaude = { ...spec, claude: '/Users/alpha/.local/bin/claude' };
  expect(launchdPlist(withClaude, '/Users/alpha')).toContain('<key>OVERVIEW_CLAUDE_FOUND</key><string>/Users/alpha/.local/bin/claude</string>');
  await createServiceManager('linux', deps()).install(withClaude);
  expect(readFileSync(join(home, '.config/systemd/user/0v5rvi5w.service'), 'utf8')).toContain('Environment="OVERVIEW_CLAUDE_FOUND=/Users/alpha/.local/bin/claude"');
});
it('a path the unit file cannot hold is left out with a warning; the plist takes it', async () => {
  const odd = { ...spec, tmux: '/w/a"b/tmux' };
  await createServiceManager('linux', deps()).install(odd);
  expect(readFileSync(join(home, '.config/systemd/user/0v5rvi5w.service'), 'utf8')).not.toContain('OVERVIEW_TMUX');
  expect(lines.some(l => l.startsWith('warning: the path /w/a"b/tmux cannot be recorded'))).toBe(true);
  expect(launchdPlist(odd, home)).toContain('<key>OVERVIEW_TMUX</key><string>/w/a"b/tmux</string>');
});
