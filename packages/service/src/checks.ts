import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { basename, join } from 'node:path';
import type { Config } from './config.js';
import { paths, planSettings, WINDOW_CALLS, type Exec } from './install/plan.js';
import { addHooks } from './install/settings.js';
import type { Layout } from './locate.js';
import { MIN_NODE_MAJOR, MIN_TMUX } from './minimums.js';
import { resolveTmux } from './tmuxpath.js';
import { findOnPath, resolveClaude } from './wrap.js';

/** One line of `doctor` and `install` output. `path` is where a program was found. */
export interface Check { id: string; status: 'ok' | 'warn' | 'fail'; text: string; fix?: string; path?: string }
/** The service's own view: what it sees from inside its (systemd or launchd) environment. */
export interface Health { version: string; node: string; checks: Check[] }
/** Everything a check reads from the machine, so tests can stand in for it. */
/** `platform` picks the check list and the fix texts; left out, it means Linux. */
/** `realpath` follows symlinks (it may throw); left out, programs are taken for what their name says. */
export interface Probe { env: NodeJS.ProcessEnv; nodeVersion: string; exec: Exec; platform?: NodeJS.Platform; realpath?: (path: string) => string }

export const realProbe = (): Probe => ({
  env: process.env,
  nodeVersion: process.versions.node,
  platform: process.platform,
  realpath: realpathSync,
  exec: (cmd, args) => new Promise((res, rej) =>
    execFile(cmd, args, { timeout: 5000 }, (err, stdout) => (err ? rej(err) : res({ stdout: String(stdout) })))),
});

export function checkNode(nodeVersion: string): Check {
  const ok = Number(nodeVersion.split('.')[0]) >= MIN_NODE_MAJOR;
  return ok
    ? { id: 'node', status: 'ok', text: `Node ${nodeVersion} (needs ${MIN_NODE_MAJOR} or newer)` }
    : { id: 'node', status: 'fail', text: `Node ${nodeVersion} is too old (needs ${MIN_NODE_MAJOR} or newer)`, fix: `install Node ${MIN_NODE_MAJOR} or newer` };
}

/** How to get tmux on this platform; also shown in the panel. */
export const tmuxFix = (platform?: NodeJS.Platform): string => (platform === 'darwin' ? 'brew install tmux' : 'sudo apt install tmux');

export async function checkTmux(probe: Probe): Promise<Check> {
  const path = resolveTmux(probe.env);
  if (!path) {
    return { id: 'tmux', status: 'warn', text: 'tmux not found: sessions in a plain terminal get no prompt box', fix: tmuxFix(probe.platform) };
  }
  let out = '';
  try { out = (await probe.exec(path, ['-V'])).stdout; } catch { /* version stays unknown */ }
  const m = /(\d+)\.(\d+)[a-z]?/.exec(out);
  if (!m) return { id: 'tmux', status: 'ok', text: `tmux at ${path} (version unknown)`, path };
  const [major, minor] = [Number(m[1]), Number(m[2])];
  const version = m[0];
  // An older tmux is still used: the minimum is what was tested, not a gate.
  if (major < MIN_TMUX[0] || (major === MIN_TMUX[0] && minor < MIN_TMUX[1])) {
    return { id: 'tmux', status: 'warn', text: `tmux ${version} at ${path} is older than ${MIN_TMUX.join('.')}, the oldest version tested`, path };
  }
  return { id: 'tmux', status: 'ok', text: `tmux ${version} at ${path}`, path };
}

type Program = 'curl' | 'code' | 'gnome-terminal' | 'zenity';
const MISSING: Record<Program, { why: string; fix: string; required?: true }> = {
  // hook.sh and ask.sh post to the service with curl; stock Ubuntu desktop does not ship it
  curl: {
    why: 'the hooks cannot reach the service, so sessions update late and requests cannot be answered from the panel',
    fix: 'sudo apt install curl', required: true,
  },
  code: { why: 'the VS Code extension cannot be installed', fix: 'install VS Code and make sure "code" is on the PATH' },
  'gnome-terminal': { why: '"New session" and "Resume…" cannot open a terminal', fix: 'sudo apt install gnome-terminal' },
  zenity: { why: '"New session" cannot ask for a folder', fix: 'sudo apt install zenity' },
};

export function checkProgram(id: Program, probe: Probe): Check {
  const path = findOnPath(id, probe.env.PATH ?? '');
  if (path && id === 'gnome-terminal') {
    // Some distributions link the name to another terminal, which does not take GNOME Terminal's arguments.
    let real = path;
    try { real = probe.realpath?.(path) ?? path; } catch { /* cannot be resolved: taken for what its name says */ }
    if (!basename(real).startsWith('gnome-terminal')) {
      return {
        id, status: 'warn', path,
        text: `gnome-terminal at ${path} is ${real}, not GNOME Terminal: "New session" and "Resume…" cannot open a terminal`,
        fix: 'install GNOME Terminal (sudo apt install gnome-terminal) and make sure it comes first on the PATH',
      };
    }
  }
  return path
    ? { id, status: 'ok', text: `${id} at ${path}`, path }
    : { id, status: MISSING[id].required ? 'fail' : 'warn', text: `${id} not found: ${MISSING[id].why}`, fix: missingFix(id, probe.platform) };
}

const MAC_FIX: Partial<Record<Program, string>> = {
  curl: 'curl is part of macOS: check that /usr/bin is on the PATH',
  code: 'install VS Code',
};
const missingFix = (id: Program, platform?: NodeJS.Platform): string => (platform === 'darwin' ? MAC_FIX[id] : undefined) ?? MISSING[id].fix;

/** Where macOS apps are installed: for everyone, then for this user. */
export const appDirsFor = (home: string): string[] => ['/Applications', join(home, 'Applications')];
const CODE_IN_APP = 'Visual Studio Code.app/Contents/Resources/app/bin/code';

/**
 * The `code` command: the first on PATH. On macOS VS Code does not put it there unless asked, so the copy inside the
 * app is the fallback, in `appDirs` order (default: /Applications, then ~/Applications).
 */
export function findCode(env: NodeJS.ProcessEnv, home: string, platform?: NodeJS.Platform, appDirs?: string[]): string | undefined {
  const onPath = findOnPath('code', env.PATH ?? '');
  if (onPath || platform !== 'darwin') return onPath;
  for (const dir of appDirs ?? appDirsFor(home)) {
    const candidate = join(dir, CODE_IN_APP);
    try {
      if (statSync(candidate).isFile()) { accessSync(candidate, constants.X_OK); return candidate; }
    } catch { /* not here */ }
  }
  return undefined;
}

export function checkCode(probe: Probe, home: string, appDirs?: string[]): Check {
  const path = findCode(probe.env, home, probe.platform, appDirs);
  return path ? { id: 'code', status: 'ok', text: `code at ${path}`, path } : checkProgram('code', probe);
}

/** claude as this process would start it: the path `install` recorded for the service, else the PATH. */
export function checkClaude(probe: Probe): Check {
  const path = resolveClaude(probe.env);
  return path
    ? { id: 'claude', status: 'ok', text: `claude at ${path}`, path }
    : {
      id: 'claude', status: 'warn', text: 'claude not found: "New session" and "Resume…" cannot start Claude Code',
      fix: 'install Claude Code (https://code.claude.com/docs/en/setup), then run 0v5rvi5w install',
    };
}

/**
 * The Linux desktop, from the two variables a desktop session sets. Only what is set can speak against
 * GNOME on Wayland: with one or both unset (ssh, a service started outside the session) it is unknown.
 */
export function desktopKind(env: NodeJS.ProcessEnv): 'gnome-wayland' | 'unsupported' | 'unknown' {
  const desktop = env.XDG_CURRENT_DESKTOP || undefined, type = env.XDG_SESSION_TYPE || undefined;
  const gnome = desktop?.split(':').some(d => d.toLowerCase() === 'gnome');
  const wayland = type === undefined ? undefined : type.toLowerCase() === 'wayland';
  if (gnome === false || wayland === false) return 'unsupported';
  return gnome && wayland ? 'gnome-wayland' : 'unknown';
}

export function checkDesktop(probe: Probe): Check {
  const kind = desktopKind(probe.env);
  if (kind === 'gnome-wayland') return { id: 'desktop', status: 'ok', text: 'desktop: GNOME on Wayland' };
  if (kind === 'unknown') {
    return {
      id: 'desktop', status: 'warn', text: 'no desktop session here: cannot tell whether this desktop is supported',
      fix: 'run 0v5rvi5w doctor in a terminal on the desktop',
    };
  }
  const desktop = probe.env.XDG_CURRENT_DESKTOP || 'an unknown desktop', type = probe.env.XDG_SESSION_TYPE || 'an unknown session type';
  return {
    id: 'desktop', status: 'warn',
    text: `desktop ${desktop} on ${type} is not supported (only GNOME on Wayland): Jump, "New session" and "Resume…" will not work`,
    fix: 'support for other desktops is tracked in https://github.com/slashben/0v5rvi5w/issues/50',
  };
}

export async function checkWindowCalls(probe: Probe): Promise<Check> {
  let state: 'active' | 'inactive' | 'error' | 'missing' | 'unknown';
  try {
    const info = (await probe.exec('gnome-extensions', ['info', WINDOW_CALLS])).stdout;
    state = /^\s*State:\s*ACTIVE\s*$/m.test(info) ? 'active' : /^\s*State:\s*ERROR\s*$/m.test(info) ? 'error' : 'inactive';
  } catch {
    // Not installed, or GNOME cannot be asked from here (no desktop session, as over ssh). Only the first
    // may be answered with "install it": installing on top of an installed extension leaves it in ERROR.
    try { state = (await probe.exec('gnome-extensions', ['list'])).stdout.split('\n').includes(WINDOW_CALLS) ? 'inactive' : 'missing'; }
    catch { state = 'unknown'; }
  }
  const warn = (text: string, effect: string, fix: string): Check => ({ id: 'window-calls', status: 'warn', text: `${text}: jumping to windows ${effect}`, fix });
  switch (state) {
    case 'active': return { id: 'window-calls', status: 'ok', text: 'Window Calls extension is active' };
    // GNOME Shell's own install call: it shows a dialog, and the extension is active right after, with no
    // log-out. Asked of the shell itself: the org.gnome.Shell.Extensions helper in front of it exits
    // before answering, and a second install on top of the first leaves the extension in ERROR.
    case 'missing': return warn('Window Calls extension is not installed', 'will not work',
      `run \`gdbus call --session --timeout 120 --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Extensions.InstallRemoteExtension ${WINDOW_CALLS}\` once and choose Install in the dialog that GNOME shows`);
    case 'error': return warn('Window Calls extension failed to start', 'will not work', 'log out and back in');
    case 'unknown': return warn('could not ask GNOME about the Window Calls extension', 'may not work', 'run 0v5rvi5w doctor in a terminal on the GNOME desktop');
    default: return warn('Window Calls extension is not active', 'will not work',
      `run \`gnome-extensions enable ${WINDOW_CALLS}\`. If it is still not active, log out and back in`);
  }
}

/** One line per config folder that exists. Ok exactly when `install` would leave the settings file as it is. */
export function checkHooks(config: Config, home: string): Check[] {
  const p = paths(home);
  const show = (dir: string): string => (dir === home ? '~' : dir.startsWith(home + '/') ? '~' + dir.slice(home.length) : dir);
  return planSettings(config).map((plan): Check => {
    const id = `hooks:${plan.dir}`;
    if ('skip' in plan) {
      return { id, status: 'fail', text: plan.skip, fix: `repair ${join(plan.dir, 'settings.json')}, then run 0v5rvi5w install` };
    }
    let current = false;
    try { current = plan.exists && isDeepStrictEqual(addHooks(plan.settings, p.hook, p.ask), plan.settings); } catch { /* unexpected hooks shape */ }
    return current
      ? { id, status: 'ok', text: `hooks in ${show(plan.dir)}` }
      : { id, status: 'fail', text: `hooks are missing or out of date in ${show(plan.dir)}`, fix: '0v5rvi5w install' };
  });
}

/**
 * The settings only name the hook scripts; the scripts carry the port. Ok when both are executable and are exactly
 * what `install` would write for this port, so a port changed in the config after install is caught.
 */
export function checkHookScripts(port: number, home: string, assetsDir: string): Check {
  const p = paths(home);
  const current = ([[p.hook, 'hook.sh'], [p.ask, 'ask.sh']] as const).every(([file, name]) => {
    try {
      accessSync(file, constants.X_OK);
      return readFileSync(file, 'utf8') === readFileSync(join(assetsDir, name), 'utf8').replace('__PORT__', String(port));
    } catch { return false; }
  });
  const where = 'hook scripts in ~/.local/share/0v5rvi5w';
  return current
    ? { id: 'hook-scripts', status: 'ok', text: `${where} post to port ${port}` }
    : { id: 'hook-scripts', status: 'fail', text: `${where} are missing or out of date (the service port is ${port})`, fix: '0v5rvi5w install' };
}

/** Whether the `0v5rvi5w` command resolves; undefined in a repo checkout, where there is no such command. */
export function checkCommand(layout: Layout, env: NodeJS.ProcessEnv): Check | undefined {
  if (!layout.packaged) return undefined;
  const path = findOnPath('0v5rvi5w', env.PATH ?? '');
  if (path) return { id: 'command', status: 'ok', text: `0v5rvi5w command at ${path}`, path };
  // npm puts a global package at <prefix>/lib/node_modules/<name> and its command in <prefix>/bin
  const binDir = join(layout.root, '..', '..', '..', 'bin');
  return {
    id: 'command', status: 'warn', text: '0v5rvi5w is not on your PATH',
    fix: `add this line to your shell profile: export PATH="${binDir}:$PATH"`,
  };
}

/** The checks whose answer depends on the environment the service runs in. */
export async function serviceChecks(probe: Probe): Promise<Check[]> {
  if (probe.platform === 'darwin') return [await checkTmux(probe), checkClaude(probe)];
  return [await checkTmux(probe), checkProgram('gnome-terminal', probe), checkProgram('zenity', probe), checkClaude(probe)];
}

const LABEL = { ok: 'ok', warn: 'warn', fail: 'FAIL' } as const;
export function formatCheck(c: Check): string {
  return `${LABEL[c.status].padEnd(6)}${c.text}${c.fix ? `. Fix: ${c.fix}` : ''}`;
}
