import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Check, Health, Probe } from './checks.js';
import type { Config } from './config.js';
import { collectChecks, realFetchHealth, runDoctor, type DoctorDeps, type HealthResult } from './doctor.js';
import { paths } from './install/plan.js';
import { addHooks } from './install/settings.js';
import type { Layout } from './locate.js';

let root: string, bin: string, home: string, cfg: string, config: Config;
const exe = (name: string, dir = bin): string => {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name); writeFileSync(p, '#!/bin/sh\n'); chmodSync(p, 0o755); return p;
};
let layout: Layout;
const GNOME = { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', XDG_SESSION_TYPE: 'wayland' };
const probe = (desktop: NodeJS.ProcessEnv = GNOME): Probe => ({
  env: { PATH: bin, ...desktop }, nodeVersion: '22.1.0',
  exec: async cmd => ({ stdout: cmd === 'gnome-extensions' ? '  State: ACTIVE\n' : 'tmux 3.4\n' }),
});
const okCheck = (id: string, path?: string): Check => ({ id, status: 'ok', text: `${id} ok`, ...(path ? { path } : {}) });
const health = (over: Partial<Health> = {}): Health => ({
  version: '0.1.0', node: '22.1.0',
  checks: [okCheck('tmux', join(bin, 'tmux')), okCheck('gnome-terminal', join(bin, 'gnome-terminal')), okCheck('zenity', join(bin, 'zenity'))],
  ...over,
});
const deps = (h: HealthResult | (() => Promise<HealthResult>) = health(), over: Partial<DoctorDeps> = {}): DoctorDeps => ({
  config, layout, home, probe: probe(), fetchHealth: typeof h === 'function' ? h : async () => h, ...over,
});
const allPrograms = (): void => { for (const n of ['curl', 'tmux', 'code', 'gnome-terminal', 'zenity', 'claude']) exe(n); };
const missing = (id: string): Check => ({ id, status: 'warn', text: `${id} not found` });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'doctor-'));
  bin = join(root, 'bin'); home = join(root, 'home'); cfg = join(home, '.claude');
  mkdirSync(bin); mkdirSync(cfg, { recursive: true });
  const p = paths(home);
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify(addHooks({}, p.hook, p.ask)));
  config = { configDirs: [cfg], port: 4999, stateDir: join(home, 'state') };
  const assets = join(root, 'assets'); mkdirSync(assets);
  mkdirSync(join(home, '.local/share/0v5rvi5w'), { recursive: true });
  for (const [file, name] of [[p.hook, 'hook.sh'], [p.ask, 'ask.sh']] as const) {
    writeFileSync(join(assets, name), `#!/bin/sh\n# ${name} __PORT__\n`);
    writeFileSync(file, `#!/bin/sh\n# ${name} 4999\n`); chmodSync(file, 0o755);
  }
  layout = { root: '/repo/packages/service', packaged: false, version: '0.1.0', assetsDir: assets, webDir: '', vsixDir: '', cliJs: '' };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('runDoctor', () => {
  it('all good prints one ok line per check, in order, and exits 0', async () => {
    allPrograms();
    const r = await runDoctor(deps());
    expect(r.exitCode).toBe(0);
    expect(r.lines).toEqual([
      'ok    Node 22.1.0 (needs 20 or newer)'.replace('20', String((await import('./minimums.js')).MIN_NODE_MAJOR)),
      'ok    desktop: GNOME on Wayland',
      `ok    curl at ${join(bin, 'curl')}`,
      `ok    tmux 3.4 at ${join(bin, 'tmux')}`,
      'ok    Window Calls extension is active',
      `ok    code at ${join(bin, 'code')}`,
      `ok    gnome-terminal at ${join(bin, 'gnome-terminal')}`,
      `ok    zenity at ${join(bin, 'zenity')}`,
      `ok    claude at ${join(bin, 'claude')}`,
      'ok    hooks in ~/.claude',
      'ok    hook scripts in ~/.local/share/0v5rvi5w post to port 4999',
      'ok    service is running on port 4999',
    ]);
  });
  it('on another desktop: one warn, no Window Calls, gnome-terminal or zenity lines, exit 0', async () => {
    allPrograms();
    const r = await runDoctor(deps(health(), { probe: probe({ XDG_CURRENT_DESKTOP: 'MATE', XDG_SESSION_TYPE: 'x11' }) }));
    expect(r.exitCode).toBe(0);
    expect(r.lines[1]).toMatch(/^warn  desktop MATE on x11 is not supported/);
    expect(r.lines.join('\n')).not.toMatch(/Window Calls|gnome-terminal|zenity|GNOME desktop/);
  });
  it('with no desktop session: one warn, no Window Calls line, the programs are still checked', async () => {
    allPrograms();
    const r = await runDoctor(deps(health(), { probe: probe({}) }));
    expect(r.lines[1]).toMatch(/^warn  no desktop session here/);
    expect(r.lines.join('\n')).not.toMatch(/Window Calls/);
    expect(r.lines.some(l => l.includes('gnome-terminal at'))).toBe(true);
  });
  it('a missing optional program is a warn and still exits 0, with no comparison line', async () => {
    for (const n of ['curl', 'code', 'gnome-terminal', 'zenity']) exe(n);
    const r = await runDoctor(deps(health({ checks: [missing('tmux'), okCheck('gnome-terminal', join(bin, 'gnome-terminal')), okCheck('zenity', join(bin, 'zenity'))] })));
    expect(r.exitCode).toBe(0);
    expect(r.lines.filter(l => l.includes('tmux'))).toEqual([
      'warn  tmux not found: sessions in a plain terminal get no prompt box. Fix: sudo apt install tmux',
    ]);
  });
  it('service down is a fail and exits 1', async () => {
    allPrograms();
    const r = await runDoctor(deps('down'));
    expect(r.exitCode).toBe(1);
    expect(r.lines.at(-1)).toBe('FAIL  service is not running on port 4999. Fix: 0v5rvi5w install, or see: systemctl --user status 0v5rvi5w');
  });
  it('an older service without /api/health is a fail', async () => {
    allPrograms();
    const r = await runDoctor(deps('no-health'));
    expect(r.exitCode).toBe(1);
    expect(r.lines.at(-1)).toBe('FAIL  the running service is older than this command. Fix: 0v5rvi5w install');
  });
  it('something else on the port is a fail', async () => {
    allPrograms();
    const r = await runDoctor(deps('bad-answer'));
    expect(r.exitCode).toBe(1);
    expect(r.lines.at(-1)).toContain('FAIL  something else is answering on port 4999');
  });
  it('shell finds tmux, service does not: extra FAIL line', async () => {
    allPrograms();
    const r = await runDoctor(deps(health({ checks: [missing('tmux'), okCheck('gnome-terminal', join(bin, 'gnome-terminal')), okCheck('zenity', join(bin, 'zenity'))] })));
    expect(r.exitCode).toBe(1);
    expect(r.lines.at(-1)).toBe('FAIL  tmux: the service cannot find it (its PATH differs from this shell). Fix: 0v5rvi5w install');
    expect(r.lines).toContain(`ok    tmux 3.4 at ${join(bin, 'tmux')}`);
  });
  it('different tmux paths: extra warn line naming both, exit 0', async () => {
    allPrograms();
    const r = await runDoctor(deps(health({ checks: [okCheck('tmux', '/usr/bin/tmux'), okCheck('gnome-terminal', join(bin, 'gnome-terminal')), okCheck('zenity', join(bin, 'zenity'))] })));
    expect(r.exitCode).toBe(0);
    expect(r.lines.at(-1)).toBe(`warn  tmux: the service uses /usr/bin/tmux, this shell finds ${join(bin, 'tmux')}. Fix: 0v5rvi5w install`);
  });
  it('service cannot find claude though this shell does: FAIL, fixed by install recording the PATH', async () => {
    allPrograms();
    const r = await runDoctor(deps(health({ checks: [okCheck('tmux', join(bin, 'tmux')), okCheck('gnome-terminal', join(bin, 'gnome-terminal')), okCheck('zenity', join(bin, 'zenity')), missing('claude')] })));
    expect(r.exitCode).toBe(1);
    expect(r.lines.at(-1)).toBe(`FAIL  claude: the service cannot find it (it looks at the path install recorded, then its own PATH). Fix: 0v5rvi5w install`);
  });
  it('service cannot find zenity: FAIL names the folder', async () => {
    allPrograms();
    const r = await runDoctor(deps(health({ checks: [okCheck('tmux', join(bin, 'tmux')), okCheck('gnome-terminal', join(bin, 'gnome-terminal')), missing('zenity')] })));
    expect(r.exitCode).toBe(1);
    expect(r.lines.at(-1)).toBe(`FAIL  zenity: the service cannot find it; ${bin} is not on the service's PATH. Fix: install zenity system-wide (sudo apt install zenity)`);
  });
  it('version mismatch is a fail', async () => {
    allPrograms();
    const r = await runDoctor(deps(health({ version: '0.0.9' })));
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain('FAIL  the running service is version 0.0.9, this command is 0.1.0. Fix: 0v5rvi5w install');
  });
  it('a health answer without one of the checks adds no comparison line', async () => {
    allPrograms();
    const r = await runDoctor(deps(health({ checks: [] })));
    expect(r.exitCode).toBe(0);
    expect(r.lines).toHaveLength(12);
  });

  it('hook scripts that post to another port are a fail, even with the settings in place', async () => {
    allPrograms();
    const r = await runDoctor(deps(health(), { config: { ...config, port: 5001 } }));
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain('ok    hooks in ~/.claude');
    expect(r.lines).toContain('FAIL  hook scripts in ~/.local/share/0v5rvi5w are missing or out of date (the service port is 5001). Fix: 0v5rvi5w install');
  });
  it('a service running on a Node below the minimum is a fail, whatever Node this shell has', async () => {
    allPrograms();
    const r = await runDoctor(deps(health({ node: '16.20.0' })));
    expect(r.exitCode).toBe(1);
    expect(r.lines[0]).toMatch(/^ok    Node 22\.1\.0/);
    expect(r.lines.at(-1)).toMatch(/^FAIL  the service runs on Node 16\.20\.0, which is too old \(needs \d+ or newer\)\. Fix: install Node \d+ or newer, then run 0v5rvi5w install$/);
  });
  it('a health answer without a Node version adds no line', async () => {
    allPrograms();
    const r = await runDoctor(deps({ ...health(), node: undefined } as any));
    expect(r.exitCode).toBe(0);
  });
  it('a missing curl is a fail and exits 1', async () => {
    for (const n of ['tmux', 'code', 'gnome-terminal', 'zenity']) exe(n);
    const r = await runDoctor(deps());
    expect(r.exitCode).toBe(1);
    expect(r.lines[2]).toMatch(/^FAIL  curl not found: .*Fix: sudo apt install curl$/);
  });
});

describe('collectChecks', () => {
  it('skipInstalled leaves out the hooks and service lines and does not ask the service', async () => {
    allPrograms();
    let asked = 0;
    const out = await collectChecks(deps(async () => { asked++; return health(); }), { skipInstalled: true });
    expect(out.map(c => c.id)).toEqual(['node', 'desktop', 'curl', 'tmux', 'window-calls', 'code', 'gnome-terminal', 'zenity', 'claude']);
    expect(asked).toBe(0);
  });
  it('retries a down service until serviceWaitMs', async () => {
    allPrograms();
    const answers: HealthResult[] = ['down', 'down', health()];
    const slept: number[] = [];
    const out = await collectChecks(deps(async () => answers.shift()!, { sleep: async ms => { slept.push(ms); } }), { serviceWaitMs: 5000 });
    expect(out.find(c => c.id === 'service')!.status).toBe('ok');
    expect(slept).toEqual([250, 250]);
  });
  it('gives up after serviceWaitMs', async () => {
    let asked = 0;
    const out = await collectChecks(deps(async () => { asked++; return 'down'; }, { sleep: async () => {} }), { serviceWaitMs: 1000 });
    expect(out.find(c => c.id === 'service')!.status).toBe('fail');
    expect(asked).toBe(5);
  });
  it('asks once without a wait', async () => {
    let asked = 0;
    await collectChecks(deps(async () => { asked++; return 'down'; }));
    expect(asked).toBe(1);
  });
});

describe('realFetchHealth', () => {
  let server: http.Server | undefined;
  const serve = async (handler: http.RequestListener): Promise<number> => {
    server = http.createServer(handler);
    await new Promise<void>(r => server!.listen(0, '127.0.0.1', r));
    return (server.address() as AddressInfo).port;
  };
  afterEach(async () => { server?.closeAllConnections(); await new Promise(r => (server ? server.close(r) : r(undefined))); server = undefined; });

  it('returns the health object', async () => {
    const h = health();
    const port = await serve((_q, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(h)); });
    expect(await realFetchHealth(port)()).toEqual(h);
  });
  it('404 is no-health', async () => {
    const port = await serve((_q, res) => { res.writeHead(404).end(); });
    expect(await realFetchHealth(port)()).toBe('no-health');
  });
  it('non-JSON, a wrong shape, and another status are bad-answer', async () => {
    let body = 'hello', status = 200;
    const port = await serve((_q, res) => { res.writeHead(status).end(body); });
    expect(await realFetchHealth(port)()).toBe('bad-answer');
    body = '{"version":"1"}';
    expect(await realFetchHealth(port)()).toBe('bad-answer');
    body = 'null';
    expect(await realFetchHealth(port)()).toBe('bad-answer');
    body = '{}'; status = 500;
    expect(await realFetchHealth(port)()).toBe('bad-answer');
  });
  it('a server that never answers is down within 3 s', async () => {
    const port = await serve(() => { /* hang */ });
    const t = Date.now();
    expect(await realFetchHealth(port)()).toBe('down');
    expect(Date.now() - t).toBeLessThan(3000);
  }, 6000);
  it('a closed port is down', async () => {
    const port = await serve(() => {});
    await new Promise(r => server!.close(r)); server = undefined;
    expect(await realFetchHealth(port)()).toBe('down');
  });
});

describe('macOS', () => {
  const macDeps = (h: HealthResult = health({ checks: [okCheck('tmux', join(bin, 'tmux')), okCheck('claude', join(bin, 'claude'))] })): DoctorDeps & { ran: string[] } => {
    const ran: string[] = [];
    return {
      ...deps(h), ran, appDirs: [join(root, 'Applications')],
      probe: { ...probe(), platform: 'darwin', exec: async cmd => { ran.push(cmd); return { stdout: 'tmux 3.4\n' }; } },
    };
  };
  it('lists the macOS checks, all ok, and never asks GNOME', async () => {
    for (const n of ['curl', 'tmux', 'code', 'claude']) exe(n);
    const d = macDeps();
    const checks = await collectChecks(d);
    expect(checks.map(c => c.id)).toEqual(['node', 'curl', 'tmux', 'claude', 'code', `hooks:${cfg}`, 'hook-scripts', 'service']);
    expect(checks.some(c => c.text.includes('desktop'))).toBe(false);
    expect(checks.filter(c => c.status !== 'ok').map(c => c.id)).toEqual([]);
    expect(d.ran).toEqual([join(bin, 'tmux')]);
    expect((await runDoctor(macDeps())).exitCode).toBe(0);
  });
  it('finds code inside the app when it is not on the PATH', async () => {
    for (const n of ['curl', 'tmux']) exe(n);
    const inApp = exe('code', join(root, 'Applications/Visual Studio Code.app/Contents/Resources/app/bin'));
    const code = (await collectChecks(macDeps())).find(c => c.id === 'code');
    expect(code).toMatchObject({ status: 'ok', path: inApp });
  });
  it('a service that is down points at the log file', async () => {
    const r = await runDoctor(macDeps('down'));
    expect(r.lines).toContain('FAIL  service is not running on port 4999. Fix: 0v5rvi5w install, or see ~/Library/Logs/0v5rvi5w.log');
  });
  it('shell finds tmux, service does not: extra FAIL line, as on Linux', async () => {
    for (const n of ['curl', 'tmux', 'code']) exe(n);
    const r = await runDoctor(macDeps(health({ checks: [missing('tmux')] })));
    expect(r.lines).toContain('FAIL  tmux: the service cannot find it (its PATH differs from this shell). Fix: 0v5rvi5w install');
  });
  it('shell finds claude, the service does not: the same FAIL line as on Linux', async () => {
    for (const n of ['curl', 'tmux', 'code', 'claude']) exe(n);
    const r = await runDoctor(macDeps(health({ checks: [okCheck('tmux', join(bin, 'tmux')), missing('claude')] })));
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain('FAIL  claude: the service cannot find it (it looks at the path install recorded, then its own PATH). Fix: 0v5rvi5w install');
  });
});
