#!/usr/bin/env node
// Measures what the service costs when nobody looks at it: peak memory after startup and CPU time while idle.
// It runs the built service of a checkout on a spare port, under a temporary home with stand-in sessions
// (idle `sleep` processes) that have long transcripts. No browser tab connects. Linux only.
//
//   node scripts/measure-idle.mjs <repoRoot> [--port 4793] [--seconds 300] [--sessions 12] [--mb 40]
//
// Prints one JSON line: { startupPeakRssMb, idleCpuSeconds, idleRssMb, seconds, sessions, mb }.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SETTLE_S = 10;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = msg => { console.error(`measure-idle: ${msg}`); process.exit(2); };

const args = process.argv.slice(2);
const repoRoot = args[0] && !args[0].startsWith('--') ? resolve(args[0]) : fail('usage: measure-idle.mjs <repoRoot> [--port N] [--seconds N] [--sessions N] [--mb N]');
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i < 0 ? def : Number(args[i + 1]); };
const port = opt('port', 4793), seconds = opt('seconds', 300), sessions = opt('sessions', 12), mb = opt('mb', 40);
if (process.platform !== 'linux') fail('it reads /proc, so it runs on Linux only');
if (![port, seconds, sessions, mb].every(n => Number.isInteger(n) && n > 0)) fail('the options take whole numbers above 0');
if (port === 4777) fail('port 4777 is the default port of a real install: choose another');
const cli = join(repoRoot, 'packages', 'service', 'dist', 'cli.js');
if (!existsSync(cli)) fail(`${cli} is missing: run npm run build in ${repoRoot} first`);

/** One turn: a prompt, many tool calls with their results, an answer. About 170 kB, some of it not ASCII. */
function turn(s, t) {
  const at = i => new Date(1_700_000_000_000 + (t * 100 + i) * 1000).toISOString();
  const line = (type, i, content) => JSON.stringify({ type, uuid: `u-${s}-${t}-${i}`, timestamp: at(i), message: { content } }) + '\n';
  let out = line('user', 0, [{ type: 'text', text: `Turn ${t}: résumé of the next step, 次のステップ` }]);
  for (let i = 1; i <= 40; i++) {
    const id = `tool-${s}-${t}-${i}`;
    out += line('assistant', i, [{ type: 'tool_use', id, name: 'Bash', input: { command: `grep -rn "pattern ${i}" src` } }]);
    out += line('user', i, [{ type: 'tool_result', tool_use_id: id, content: `src/file${i}.ts: café 日本語 `.repeat(150) }]);
  }
  return out + line('assistant', 41, [{ type: 'text', text: `Turn ${t} is done: ${'all checks pass. '.repeat(20)}` }]);
}

function writeTranscript(path, s) {
  const fd = openSync(path, 'w');
  try {
    for (let t = 0, bytes = 0; bytes < mb * 1024 * 1024; t++) bytes += writeSync(fd, turn(s, t));
  } finally { closeSync(fd); }
}

const tick = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));
/** utime + stime of a process, in seconds. */
function cpuSeconds(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return (Number(f[11]) + Number(f[12])) / tick;
}
const statusMb = (pid, key) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024;

const root = mkdtempSync(join(tmpdir(), 'ovw-measure-'));
const home = join(root, 'home');
const configDir = join(home, '.claude');
const standins = [];
let service;
const stop = () => {
  for (const p of [...standins, service]) { try { p?.kill('SIGKILL'); } catch { /* already gone */ } }
  rmSync(root, { recursive: true, force: true });
};
process.on('SIGINT', () => { stop(); process.exit(130); });

try {
  for (const d of [join(configDir, 'sessions'), join(configDir, 'projects', '-work'), join(root, 'config', '0v5rvi5w'), join(root, 'state'), join(root, 'tmux')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, 'config', '0v5rvi5w', 'config.json'), JSON.stringify({ port, configDirs: ['~/.claude'] }));
  for (let s = 0; s < sessions; s++) {
    const p = spawn('sleep', ['86400'], { stdio: 'ignore' });
    standins.push(p);
    const sessionId = `measure-${s}`;
    writeFileSync(join(configDir, 'sessions', `${p.pid}.json`), JSON.stringify({
      pid: p.pid, sessionId, cwd: join(home, `work${s}`), kind: 'interactive', status: 'idle', statusUpdatedAt: Date.now(),
    }));
    writeTranscript(join(configDir, 'projects', '-work', `${sessionId}.jsonl`), s);
  }

  // Only what the service needs: no desktop session, a tmux folder with no server, no path recorded by a real install.
  const env = {
    PATH: process.env.PATH, LANG: process.env.LANG ?? 'C.UTF-8', HOME: home,
    XDG_CONFIG_HOME: join(root, 'config'), XDG_STATE_HOME: join(root, 'state'), TMUX_TMPDIR: join(root, 'tmux'),
  };
  const log = openSync(join(root, 'service.log'), 'a');
  service = spawn(process.execPath, [cli, 'serve'], { env, cwd: home, stdio: ['ignore', log, log] });
  const started = Date.now();
  for (;;) {
    if (service.exitCode !== null) throw new Error(`the service exited: ${readFileSync(join(root, 'service.log'), 'utf8').slice(-500)}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { /* not up yet */ }
    if (Date.now() - started > 60_000) throw new Error('the service did not answer within 60 s');
    await sleep(200);
  }
  await sleep(SETTLE_S * 1000);
  const startupPeakRssMb = statusMb(service.pid, 'VmHWM');
  const cpu0 = cpuSeconds(service.pid);
  await sleep(seconds * 1000);
  const round = n => Math.round(n * 100) / 100;
  console.log(JSON.stringify({
    startupPeakRssMb: round(startupPeakRssMb), idleCpuSeconds: round(cpuSeconds(service.pid) - cpu0),
    idleRssMb: round(statusMb(service.pid, 'VmRSS')), seconds, sessions, mb,
  }));
} catch (err) {
  console.error(`measure-idle: ${err.message}`);
  process.exitCode = 1;
} finally {
  stop();
}
