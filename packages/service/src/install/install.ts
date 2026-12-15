import { connect } from 'node:net';
import { execFile } from 'node:child_process';
import { accessSync, chmodSync, constants, copyFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import type { Config } from '../config.js';
import { locate, type Layout } from '../locate.js';
import { findCode, formatCheck, realProbe, type Check } from '../checks.js';
import { collectChecks, realFetchHealth } from '../doctor.js';
import { resolveTmux } from '../tmuxpath.js';
import { findOnPath } from '../wrap.js';
import { paths, planSettings, type Exec } from './plan.js';
import { createServiceManager, writeAtomic, type ServiceManager } from './servicemanager.js';
import { addHooks, hasOurHooks, removeHooks } from './settings.js';

export type { Exec };
/** How long `install` waits for the restarted service before reporting it down. */
const SERVICE_WAIT_MS = 5000;

export interface InstallOpts {
  dryRun?: boolean;
  /** Base for every path outside the config dirs. Defaults to the real home directory. */
  home?: string;
  /** Runs `code` and the service manager's command (`systemctl` or `launchctl`). Defaults to the real thing. */
  exec?: Exec;
  /** Where the hook scripts, the .vsix and cli.js live (default: found from this file; see locate). */
  layout?: Layout;
  /** Override for the .vsix to install (default: the newest one in the layout's .vsix directory). */
  vsixPath?: string;
  /** Directory searched for a .vsix when `vsixPath` is not given (default: the layout's). */
  vsixDir?: string;
  /** Picks the service manager: launchd on `darwin`, systemd otherwise (default: this machine's platform). */
  platform?: NodeJS.Platform;
  /** The user's numeric id, for the launchd domain (default: this process's). */
  uid?: number;
  /** The `code` command to run (default: `code`; on macOS the one found on PATH or inside the app, see findCode). */
  codePath?: string;
  /** Waits between checks that an old launchd agent is gone (default: a real timer). */
  sleep?: (ms: number) => Promise<void>;
  /** Whether something listens on the service's port (default: a connection attempt to 127.0.0.1). */
  portBusy?: () => Promise<boolean>;
  /** `node` for the service definition (default: the first `node` on PATH, symlinks kept; see findNode). */
  nodePath?: string;
  /** `claude` for the service (default: the first `claude` on PATH). `null` means not found. */
  claudePath?: string | null;
  /** `tmux` for the service (default: the first `tmux` on PATH). `null` means not found. */
  tmuxPath?: string | null;
  /** The dependency lines printed last; the argument is whether this is a dry run. Defaults to the real checks. */
  report?: (dryRun: boolean) => Promise<Check[]>;
  /** Called with each action line as it happens. */
  onAction?: (line: string) => void;
}

const BAK = '.0v5rvi5w-bak';

const realExec: Exec = (cmd, args) => new Promise((res, rej) =>
  execFile(cmd, args, (err, stdout) => (err ? rej(err) : res({ stdout }))));

/** The .vsix to install. A missing one is fixed differently in a repo checkout and in an installed package. */
function findVsix(layout: Layout, opts: InstallOpts): string {
  const missing = (repo: string, at: string): Error => new Error(layout.packaged
    ? `The extension package is missing from this 0v5rvi5w install (${at}). Reinstall 0v5rvi5w.`
    : `${repo} Run \`npm run package -w packages/vscode-ext\` first.`);
  if (opts.vsixPath !== undefined) {
    if (!existsSync(opts.vsixPath)) throw missing(`Extension package not found at ${opts.vsixPath}.`, opts.vsixPath);
    return opts.vsixPath;
  }
  const dir = opts.vsixDir ?? layout.vsixDir;
  let found: string | undefined;
  try { found = readdirSync(dir).filter(f => f.endsWith('.vsix')).sort().at(-1); } catch { /* none */ }
  if (!found) throw missing('No .vsix found in packages/vscode-ext.', dir);
  return join(dir, found);
}

/**
 * First executable `node` on PATH, as found (symlinks are NOT resolved, so a package manager's stable
 * link survives upgrades); falls back to process.execPath.
 */
export function findNode(pathEnv: string | undefined = process.env.PATH): string {
  for (const dir of (pathEnv ?? '').split(':')) {
    if (!dir) continue;
    const candidate = join(dir, 'node');
    try {
      if (statSync(candidate).isFile()) { accessSync(candidate, constants.X_OK); return candidate; }
    } catch { /* not here */ }
  }
  return process.execPath;
}

/** Whether a program accepts connections on the local port. */
function listening(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const s = connect({ host: '127.0.0.1', port });
    const done = (v: boolean): void => { s.destroy(); resolve(v); };
    s.setTimeout(1000, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

const HOOK_STUB = '#!/bin/sh\nexit 0\n';

/** What both `install` and `uninstall` derive from their options. */
function setup(config: Config, opts: InstallOpts, emit: (line: string) => void): { home: string; exec: Exec; dry: boolean; code: string; manager: ServiceManager; platform: NodeJS.Platform } {
  const home = opts.home ?? os.homedir();
  const exec = opts.exec ?? realExec;
  const dry = !!opts.dryRun;
  const platform = opts.platform ?? process.platform;
  // Linux keeps plain `code`, resolved by PATH when it runs; macOS rarely has it on PATH, so it is looked up.
  const code = opts.codePath ?? (platform === 'darwin' ? findCode(process.env, home, platform) : undefined) ?? 'code';
  // A launchd agent belongs to a login (gui/<uid>); as root it would be written for root and never run.
  if (platform === 'darwin' && !dry && (opts.uid ?? process.getuid?.()) === 0) {
    throw new Error('on macOS run this without sudo: the service belongs to your own login');
  }
  const manager = createServiceManager(platform, { home, exec, uid: opts.uid, dry, emit, sleep: opts.sleep, portBusy: opts.portBusy ?? (() => listening(config.port)) });
  return { home, exec, dry, code, manager, platform };
}

export async function install(config: Config, opts: InstallOpts = {}): Promise<string[]> {
  const actions: string[] = [];
  const emit = (line: string): void => { actions.push(line); opts.onAction?.(line); };
  const { home, exec, dry, code, manager, platform } = setup(config, opts, emit);
  const p = paths(home);

  // Everything that can fail without side effects comes first.
  const layout = opts.layout ?? locate();
  const vsix = findVsix(layout, opts);
  const hookSrc = readFileSync(join(layout.assetsDir, 'hook.sh'), 'utf8');
  const askSrc = readFileSync(join(layout.assetsDir, 'ask.sh'), 'utf8');
  const tmux = opts.tmuxPath === undefined ? resolveTmux() : opts.tmuxPath;
  // The service starts before the desktop session has put ~/.local/bin on the PATH: tell it where claude was found.
  const claude = opts.claudePath === undefined ? findOnPath('claude') : opts.claudePath;
  const would = dry ? 'would ' : '';
  const planned = planSettings(config).map(plan => {
    if ('skip' in plan) return { plan, next: undefined as string | undefined };
    try { return { plan, next: JSON.stringify(addHooks(plan.settings, p.hook, p.ask), null, 2) + '\n' }; }
    catch (err) { return { plan: { dir: plan.dir, skip: `${plan.file} was left untouched (${(err as Error).message})` }, next: undefined }; }
  });
  const step = async (label: string, cmd: string, args: string[]): Promise<void> => {
    if (dry) return;
    try { await exec(cmd, args); } catch (err) {
      emit(`warning: ${label} failed (${cmd} ${args.join(' ')}): ${(err as Error).message.split('\n')[0]}`);
    }
  };

  emit(`${would}write ${p.hook} (port ${config.port})`);
  if (!dry) writeAtomic(p.hook, hookSrc.replace('__PORT__', String(config.port)), 0o755);

  emit(`${would}write ${p.ask} (port ${config.port})`);
  if (!dry) writeAtomic(p.ask, askSrc.replace('__PORT__', String(config.port)), 0o755);

  for (const { plan, next } of planned) {
    if ('skip' in plan) { emit(`skipped ${plan.dir}: ${plan.skip}`); continue; }
    const bak = plan.file + BAK;
    // Only a file that has none of our hooks yet is the user's original; the first such copy is kept for good.
    const backUp = plan.exists && !hasOurHooks(plan.settings) && !existsSync(bak);
    emit(`${would}add hooks to ${plan.file}${backUp ? ` (backup at settings.json${BAK})` : plan.exists ? '' : ' (new file)'}`);
    if (dry) continue;
    if (backUp) { copyFileSync(plan.file, bak); chmodSync(bak, plan.mode); }
    writeAtomic(plan.file, next!, plan.mode);
  }

  emit(`${would}run ${code} --install-extension ${vsix}`);
  await step('extension install', code, ['--install-extension', vsix]);

  await manager.install({ node: opts.nodePath ?? findNode(), cliJs: layout.cliJs, ...(tmux ? { tmux } : {}), ...(claude ? { claude } : {}) });
  // Jump and New session script Terminal, which macOS allows only after asking once; say so before it surprises.
  if (platform === 'darwin') emit('note: the first jump or New session makes macOS ask whether "node" may control Terminal; allow it');

  // What is missing and how to fix it. These lines never change the outcome: a VS Code-only user is fine without tmux.
  const report = opts.report ?? ((dryRun: boolean) => collectChecks(
    { config, layout, home, probe: realProbe(), fetchHealth: realFetchHealth(config.port) },
    // the service was restarted a moment ago: give it a few seconds to answer
    { skipInstalled: dryRun, serviceWaitMs: dryRun ? 0 : SERVICE_WAIT_MS },
  ));
  for (const check of await report(dry)) emit(formatCheck(check));
  return actions;
}

export async function uninstall(config: Config, opts: InstallOpts = {}): Promise<string[]> {
  const actions: string[] = [];
  const emit = (line: string): void => { actions.push(line); opts.onAction?.(line); };
  const { home, exec, dry, code, manager } = setup(config, opts, emit);
  const p = paths(home);
  const would = dry ? 'would ' : '';
  const attempt = async (label: string, cmd: string, args: string[]) => {
    emit(`${would}run ${cmd} ${args.join(' ')}`);
    if (dry) return;
    try { await exec(cmd, args); } catch (err) { emit(`warning: ${label} failed: ${(err as Error).message.split('\n')[0]}`); }
  };

  await manager.uninstall();
  await attempt('extension uninstall', code, ['--uninstall-extension', '0v5rvi5w.0v5rvi5w']);

  for (const plan of planSettings(config)) {
    if ('skip' in plan) { emit(`skipped ${plan.dir}: ${plan.skip}`); continue; }
    if (!plan.exists) continue;
    emit(`${would}remove hooks from ${plan.file}${existsSync(plan.file + BAK) ? ` (backup kept at settings.json${BAK})` : ''}`);
    if (!dry) writeAtomic(plan.file, JSON.stringify(removeHooks(plan.settings), null, 2) + '\n', plan.mode);
  }

  // Running sessions may still have the hooks loaded; no-op stubs keep them from erroring.
  for (const script of [p.hook, p.ask]) {
    if (!existsSync(script)) continue;
    emit(`${would}replace ${script} with a no-op stub (running sessions may still call it)`);
    if (!dry) writeAtomic(script, HOOK_STUB, 0o755);
  }

  // Half a gigabyte the user asked for: a reinstall finds it again. Say that it is there and how to delete it.
  const voice = join(config.dataDir, 'voice');
  if (existsSync(voice)) emit(`kept ${voice} (the downloaded Nemotron voice engine). To delete it: rm -r "${voice}"`);

  // The state folder is the user's: a reinstall gets its colours back. Say that it is there and how to delete it.
  if (existsSync(config.stateDir)) {
    emit(`kept ${config.stateDir} (workspace colours, seen marks, event log). To delete it: rm -r "${config.stateDir}"`);
  }
  return actions;
}
