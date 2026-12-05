import http from 'node:http';
import { dirname } from 'node:path';
import {
  checkClaude, checkCode, checkCommand, checkDesktop, checkHooks, checkHookScripts, checkNode, checkProgram, checkTmux, checkWindowCalls, desktopKind, formatCheck, type Check, type Health, type Probe,
} from './checks.js';
import type { Config } from './config.js';
import type { Layout } from './locate.js';
import { MIN_NODE_MAJOR } from './minimums.js';

/** What asking the service for its view gave: its answer, nothing listening, a service from before /api/health, or not our service. */
export type HealthResult = Health | 'down' | 'no-health' | 'bad-answer';
export interface DoctorDeps {
  config: Config; layout: Layout; home: string; probe: Probe;
  fetchHealth: () => Promise<HealthResult>;
  /** Where VS Code may be installed on macOS (default: /Applications and ~/Applications). */
  appDirs?: string[];
  sleep?: (ms: number) => Promise<void>;
}

const RETRY_MS = 250;

function serviceCheck(h: HealthResult, port: number, platform?: NodeJS.Platform): Check {
  if (h === 'down') {
    return { id: 'service', status: 'fail', text: `service is not running on port ${port}`, fix: platform === 'darwin' ? '0v5rvi5w install, or see ~/Library/Logs/0v5rvi5w.log' : '0v5rvi5w install, or see: systemctl --user status 0v5rvi5w' };
  }
  if (h === 'no-health') return { id: 'service', status: 'fail', text: 'the running service is older than this command', fix: '0v5rvi5w install' };
  if (h === 'bad-answer') {
    return { id: 'service', status: 'fail', text: `something else is answering on port ${port}`, fix: 'stop that program, or set another port in ~/.config/0v5rvi5w/config.json' };
  }
  return { id: 'service', status: 'ok', text: `service is running on port ${port}` };
}

/** Lines for where the service, in its own environment, sees something worse than this shell does. */
function compare(shell: Check[], h: Health, layout: Layout): Check[] {
  const out: Check[] = [];
  if (h.version !== layout.version) {
    out.push({ id: 'service-version', status: 'fail', text: `the running service is version ${h.version}, this command is ${layout.version}`, fix: '0v5rvi5w install' });
  }
  // The unit pins the node that install found, which need not be this shell's (nvm).
  if (typeof h.node === 'string' && checkNode(h.node).status === 'fail') {
    out.push({
      id: 'service-node', status: 'fail', text: `the service runs on Node ${h.node}, which is too old (needs ${MIN_NODE_MAJOR} or newer)`,
      fix: `install Node ${MIN_NODE_MAJOR} or newer, then run 0v5rvi5w install`,
    });
  }
  const mine = (id: string): Check | undefined => shell.find(c => c.id === id);
  const theirs = (id: string): Check | undefined => (Array.isArray(h.checks) ? h.checks.find(c => c?.id === id) : undefined);

  const tmux = mine('tmux'), sTmux = theirs('tmux');
  if (tmux?.path && sTmux) {
    if (!sTmux.path) {
      out.push({ id: 'service-tmux', status: 'fail', text: 'tmux: the service cannot find it (its PATH differs from this shell)', fix: '0v5rvi5w install' });
    } else if (sTmux.path !== tmux.path) {
      // install records this shell's tmux for the service; two different tmux versions cannot talk to one server
      out.push({ id: 'service-tmux', status: 'warn', text: `tmux: the service uses ${sTmux.path}, this shell finds ${tmux.path}`, fix: '0v5rvi5w install' });
    }
  }
  for (const id of ['gnome-terminal', 'zenity']) {
    const m = mine(id), s = theirs(id);
    if (m?.status === 'ok' && m.path && s && s.status !== 'ok') {
      out.push({
        id: `service-${id}`, status: 'fail', text: `${id}: the service cannot find it; ${dirname(m.path)} is not on the service's PATH`,
        fix: `install ${id} system-wide (sudo apt install ${id})`,
      });
    }
  }
  // Claude Code lives in ~/.local/bin, which the service's own PATH lacks after a restart: install records where it is.
  const claude = mine('claude'), sClaude = theirs('claude');
  if (claude?.status === 'ok' && sClaude && sClaude.status !== 'ok') {
    out.push({
      id: 'service-claude', status: 'fail',
      text: 'claude: the service cannot find it (it looks at the path install recorded, then its own PATH)', fix: '0v5rvi5w install',
    });
  }
  return out;
}

/**
 * Every check line, in display order. `skipInstalled` leaves out what only exists after an install (hooks, service).
 * `serviceWaitMs` keeps asking a service that is not up yet, for `install` right after its restart.
 */
export async function collectChecks(deps: DoctorDeps, opts: { skipInstalled?: boolean; serviceWaitMs?: number } = {}): Promise<Check[]> {
  const { probe, config, layout, home } = deps;
  let checks: Check[];
  if (probe.platform === 'darwin') {
    checks = [checkNode(probe.nodeVersion), checkProgram('curl', probe), await checkTmux(probe), checkClaude(probe), checkCode(probe, home, deps.appDirs)];
  } else {
    // What only GNOME has is asked about only where it can be there: one line says the rest on another desktop.
    const kind = desktopKind(probe.env);
    checks = [
      checkNode(probe.nodeVersion), checkDesktop(probe), checkProgram('curl', probe), await checkTmux(probe),
      ...(kind === 'gnome-wayland' ? [await checkWindowCalls(probe)] : []),
      checkCode(probe, home),
      ...(kind === 'unsupported' ? [] : [checkProgram('gnome-terminal', probe), checkProgram('zenity', probe)]),
      checkClaude(probe),
    ];
  }
  if (!opts.skipInstalled) checks.push(...checkHooks(config, home), checkHookScripts(config.port, home, layout.assetsDir));
  const command = checkCommand(layout, probe.env);
  if (command) checks.push(command);
  if (opts.skipInstalled) return checks;

  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  let h = await deps.fetchHealth();
  for (let waited = 0; h === 'down' && waited < (opts.serviceWaitMs ?? 0); waited += RETRY_MS) {
    await sleep(RETRY_MS);
    h = await deps.fetchHealth();
  }
  checks.push(serviceCheck(h, config.port, probe.platform));
  if (typeof h === 'object') checks.push(...compare(checks, h, layout));
  return checks;
}

export async function runDoctor(deps: DoctorDeps): Promise<{ lines: string[]; exitCode: 0 | 1 }> {
  const checks = await collectChecks(deps);
  return { lines: checks.map(formatCheck), exitCode: checks.some(c => c.status === 'fail') ? 1 : 0 };
}

const HEALTH_TIMEOUT_MS = 2000;

export function realFetchHealth(port: number): () => Promise<HealthResult> {
  return () => new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: HEALTH_TIMEOUT_MS }, res => {
      if (res.statusCode === 404) { res.resume(); resolve('no-health'); return; }
      if (res.statusCode !== 200) { res.resume(); resolve('bad-answer'); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => { if (body.length < 1_000_000) body += d; });
      res.on('error', () => resolve('bad-answer'));
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          resolve(j && typeof j === 'object' && typeof j.version === 'string' && Array.isArray(j.checks) ? j as Health : 'bad-answer');
        } catch { resolve('bad-answer'); }
      });
    });
    // The whole exchange gets one deadline: a peer that accepts and then stays silent must not hang doctor.
    const timer = setTimeout(() => req.destroy(new Error('timeout')), HEALTH_TIMEOUT_MS);
    req.on('close', () => clearTimeout(timer));
    req.on('error', () => resolve('down'));
  });
}
