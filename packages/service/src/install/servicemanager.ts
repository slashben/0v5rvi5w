import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LAUNCHD_LABEL, paths, type Exec } from './plan.js';

/** What the service definition needs: absolute paths found by `install`. */
export interface ServiceSpec { node: string; cliJs: string; tmux?: string; claude?: string }

/** The programs whose place `install` records for the service: variable name, path, program name. */
const recordedPrograms = (spec: ServiceSpec): [string, string, string][] => [
  ...(spec.claude ? [['OVERVIEW_CLAUDE_FOUND', spec.claude, 'claude'] as [string, string, string]] : []),
  ...(spec.tmux ? [['OVERVIEW_TMUX', spec.tmux, 'tmux'] as [string, string, string]] : []),
];

export interface ManagerDeps {
  home: string;
  exec: Exec;
  /** The user's numeric id; names the launchd domain (`gui/<uid>`). Only launchd reads it (default: this process's). */
  uid?: number;
  dry: boolean;
  /** Receives each action and warning line. */
  emit: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Whether something listens on the service's port. Only launchd asks, once its own agent is stopped. */
  portBusy?: () => Promise<boolean>;
}

/** Starts the service at login and keeps it running: systemd user units on Linux, a launchd agent on macOS. */
export interface ServiceManager {
  /** Writes the definition and (re)starts the service. A failing manager command is a warning, not an error. */
  install(spec: ServiceSpec): Promise<void>;
  /** Stops the service and removes the definition. */
  uninstall(): Promise<void>;
}

export function writeAtomic(path: string, data: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(tmp, mode); // writeFileSync's mode is subject to the umask
  renameSync(tmp, path);
}

const firstLine = (err: unknown): string => (err as Error).message.split('\n')[0];
/**
 * What the program itself said. execFile's message starts with "Command failed: <command>", which the warning
 * line already shows; launchctl's reason ("Bootstrap failed: 5: Input/output error") is on the lines after it.
 */
function ownWords(err: unknown): string {
  const [first, ...rest] = (err as Error).message.split('\n').map(l => l.trim()).filter(Boolean);
  return (first?.startsWith('Command failed:') ? rest[0] : undefined) ?? first ?? '';
}

function helpers(deps: ManagerDeps, reason: (err: unknown) => string = firstLine) {
  const would = deps.dry ? 'would ' : '';
  /** A command of install: runs quietly, a failure is one warning line. */
  const step = async (label: string, cmd: string, args: string[]): Promise<void> => {
    if (deps.dry) return;
    try { await deps.exec(cmd, args); } catch (err) {
      deps.emit(`warning: ${label} failed (${cmd} ${args.join(' ')}): ${reason(err)}`);
    }
  };
  /** A command of uninstall: announced, then run. */
  const attempt = async (label: string, cmd: string, args: string[]): Promise<void> => {
    deps.emit(`${would}run ${cmd} ${args.join(' ')}`);
    if (deps.dry) return;
    try { await deps.exec(cmd, args); } catch (err) { deps.emit(`warning: ${label} failed: ${reason(err)}`); }
  };
  return { would, step, attempt };
}

/** Whether a path can be written inside the quotes of a unit's `Environment="NAME=…"` line. */
const unitSafe = (path: string): boolean => !/["\\\n]/.test(path);
/** One `Environment=` line; `%` starts a specifier in a unit file, so it is doubled. */
const unitEnv = (name: string, path: string): string => `Environment="${name}=${path.replaceAll('%', '%%')}"`;

function systemd(deps: ManagerDeps): ServiceManager {
  const { would, step, attempt } = helpers(deps);
  const unit = paths(deps.home).unit;
  return {
    async install(spec) {
      deps.emit(`${would}write ${unit}, then systemctl --user daemon-reload, enable and restart 0v5rvi5w`);
      const wanted = recordedPrograms(spec);
      for (const [, path, program] of wanted.filter(([, path]) => !unitSafe(path))) {
        deps.emit(`warning: the path ${path} cannot be recorded for the service (it contains a quote, a backslash or a line break); the service will search its own PATH for ${program}`);
      }
      if (deps.dry) return;
      writeAtomic(unit, [
        '[Unit]', 'Description=0v5rvi5w Claude Code session dashboard', '',
        '[Service]', `ExecStart="${spec.node}" "${spec.cliJs}" serve`,
        ...wanted.filter(([, path]) => unitSafe(path)).map(([name, path]) => unitEnv(name, path)), 'Restart=on-failure', '',
        '[Install]', 'WantedBy=default.target', '',
      ].join('\n'));
      await step('daemon-reload', 'systemctl', ['--user', 'daemon-reload']);
      await step('enable', 'systemctl', ['--user', 'enable', '0v5rvi5w']);
      await step('restart', 'systemctl', ['--user', 'restart', '0v5rvi5w']);
    },
    async uninstall() {
      await attempt('disable service', 'systemctl', ['--user', 'disable', '--now', '0v5rvi5w']);
      deps.emit(`${would}remove ${unit}`);
      if (!deps.dry) rmSync(unit, { force: true });
      await attempt('daemon-reload', 'systemctl', ['--user', 'daemon-reload']);
    },
  };
}

/**
 * The PATH the agent runs with. launchd gives an agent only the four system folders, which hold neither Homebrew's
 * programs nor `claude`. A fixed list, not the installing shell's PATH: that one goes stale.
 */
export const agentPath = (home: string): string => [
  join(home, '.local/bin'), '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/opt/local/bin',
  '/usr/bin', '/bin', '/usr/sbin', '/sbin',
].join(':');

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const str = (s: string): string => `<string>${xml(s)}</string>`;

export function launchdPlist(spec: ServiceSpec, home: string): string {
  const log = paths(home).log;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${str(LAUNCHD_LABEL)}`,
    '  <key>ProgramArguments</key>',
    `  <array>${str(spec.node)}${str(spec.cliJs)}${str('serve')}</array>`,
    '  <key>RunAtLoad</key><true/>',
    // restart after a crash, not after a clean stop: the launchd form of Restart=on-failure
    '  <key>KeepAlive</key>',
    '  <dict><key>SuccessfulExit</key><false/></dict>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    `    <key>PATH</key>${str(agentPath(home))}`,
    ...recordedPrograms(spec).map(([name, path]) => `    <key>${name}</key>${str(path)}`),
    '  </dict>',
    `  <key>StandardOutPath</key>${str(log)}`,
    `  <key>StandardErrorPath</key>${str(log)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** How long install waits for a loaded agent to be gone after `bootout`, which returns before it is. */
const BOOTOUT_WAIT_MS = 5000;
const BOOTOUT_POLL_MS = 100;

function launchd(deps: ManagerDeps): ServiceManager {
  const { would, step, attempt } = helpers(deps, ownWords);
  const plist = paths(deps.home).plist;
  const domain = `gui/${deps.uid ?? process.getuid?.() ?? 0}`;
  const target = `${domain}/${LAUNCHD_LABEL}`;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const loaded = async (): Promise<boolean> => {
    try { await deps.exec('launchctl', ['print', target]); return true; } catch { return false; }
  };
  return {
    async install(spec) {
      deps.emit(`${would}write ${plist}, then launchctl bootout, enable and bootstrap ${LAUNCHD_LABEL}`);
      if (deps.dry) return;
      writeAtomic(plist, launchdPlist(spec, deps.home), 0o644);
      mkdirSync(dirname(paths(deps.home).log), { recursive: true });
      // Stops a loaded agent so the new definition is the one that runs. None loaded is the normal first install.
      try { await deps.exec('launchctl', ['bootout', target]); } catch { /* not loaded */ }
      for (let waited = 0; waited < BOOTOUT_WAIT_MS && await loaded(); waited += BOOTOUT_POLL_MS) await sleep(BOOTOUT_POLL_MS);
      // The agent is stopped, so a listener is someone else's; the new agent would fail and be restarted in a loop.
      if (await deps.portBusy?.().catch(() => false)) {
        deps.emit('warning: the port is held by another program (a `0v5rvi5w serve` started by hand?); stop it and the service starts within 10 seconds');
      }
      await step('enable', 'launchctl', ['enable', target]); // clears a "disabled" mark from an earlier manual disable
      await step('bootstrap', 'launchctl', ['bootstrap', domain, plist]);
    },
    async uninstall() {
      await attempt('stop service', 'launchctl', ['bootout', target]);
      deps.emit(`${would}remove ${plist}`);
      if (!deps.dry) rmSync(plist, { force: true });
    },
  };
}

export function createServiceManager(platform: NodeJS.Platform, deps: ManagerDeps): ServiceManager {
  return platform === 'darwin' ? launchd(deps) : systemd(deps);
}
