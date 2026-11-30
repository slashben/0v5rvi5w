import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../assets/hook.sh'), 'utf8');
let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'hook-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function run(port: number, input: string): Promise<{ code: number | null; out: string; ms: number }> {
  const script = join(tmp, 'hook.sh');
  writeFileSync(script, SRC.replace('__PORT__', String(port)));
  const t0 = Date.now();
  return new Promise(resolve => {
    const p = spawn('sh', [script], { env: { ...process.env, XDG_STATE_HOME: tmp } });
    let out = '';
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (out += d));
    p.on('close', code => resolve({ code, out, ms: Date.now() - t0 }));
    p.stdin.end(input);
  });
}

// A port with nothing listening on it.
async function deadPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise(r => s.close(r));
  return port;
}
const spoolPath = () => join(tmp, '0v5rvi5w', 'spool.jsonl');

describe('hook.sh', () => {
  it('posts the payload to a local test server with ppid in the query', async () => {
    let got: { url?: string; body: string } = { body: '' };
    const server: Server = createServer((req, res) => {
      let b = ''; req.on('data', d => (b += d));
      req.on('end', () => { got = { url: req.url, body: b }; res.end('ok'); });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    try {
      const r = await run((server.address() as AddressInfo).port, '{"hook_event_name":"Stop"}');
      expect(r.code).toBe(0);
      expect(got.body).toBe('{"hook_event_name":"Stop"}');
      expect(got.url).toMatch(/^\/hook\?ppid=\d+$/);
      expect(existsSync(spoolPath())).toBe(false);
    } finally { await new Promise(r => server.close(r)); }
  });

  it('service down: exits 0 within 1.5 s, prints nothing, appends one {"at","event"} line to spool.jsonl', async () => {
    const r = await run(await deadPort(), '{"hook_event_name":"Stop"}');
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    expect(r.ms).toBeLessThan(1500);
    const lines = readFileSync(spoolPath(), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    const rec = JSON.parse(lines[0]);
    expect(typeof rec.at).toBe('number');
    expect(rec.event).toEqual({ hook_event_name: 'Stop' });
  });

  it('multi-line JSON payload is spooled as one line that parses', async () => {
    await run(await deadPort(), '{\n  "a": 1,\n  "b": [1,\n 2]\n}\n');
    const lines = readFileSync(spoolPath(), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).event).toEqual({ a: 1, b: [1, 2] });
  });

  it('spool at 1 MB is truncated and keeps only the newest line', async () => {
    mkdirSync(dirname(spoolPath()), { recursive: true });
    writeFileSync(spoolPath(), 'x'.repeat(1048576));
    const r = await run(await deadPort(), '{"a":1}');
    expect(r.code).toBe(0);
    const lines = readFileSync(spoolPath(), 'utf8').split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('');
    expect(JSON.parse(lines[0]).event).toEqual({ a: 1 });
  });

  it('server answering 500 → the line is spooled', async () => {
    const server: Server = createServer((req, res) => { req.resume(); req.on('end', () => { res.statusCode = 500; res.end(); }); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    try {
      const r = await run((server.address() as AddressInfo).port, '{"hook_event_name":"Stop"}');
      expect(r.code).toBe(0);
      const lines = readFileSync(spoolPath(), 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]).event).toEqual({ hook_event_name: 'Stop' });
    } finally { await new Promise(r => server.close(r)); }
  });

  it.skipIf(process.getuid?.() === 0)('spool at cap and unwritable: exits 0 and prints nothing', async () => {
    const stateDir = dirname(spoolPath());
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(spoolPath(), 'x'.repeat(1048576 + 10));
    chmodSync(spoolPath(), 0o444);
    chmodSync(stateDir, 0o555);
    const port = await deadPort();
    const script = join(tmp, 'hook.sh');
    writeFileSync(script, SRC.replace('__PORT__', String(port)));
    const shells = ['sh'];
    if (spawnSync('dash', ['-c', 'exit 0']).status === 0) shells.push('dash');
    try {
      for (const shell of shells) {
        const r = await new Promise<{ code: number | null; out: string; err: string }>(resolve => {
          const p = spawn(shell, [script], { env: { ...process.env, XDG_STATE_HOME: tmp } });
          let out = ''; let err = '';
          p.stdout.on('data', d => (out += d));
          p.stderr.on('data', d => (err += d));
          p.on('close', code => resolve({ code, out, err }));
          p.stdin.end('{"a":1}');
        });
        expect(r.code, shell).toBe(0);
        expect(r.out, shell).toBe('');
        expect(r.err, shell).toBe('');
      }
    } finally {
      chmodSync(stateDir, 0o755);
      chmodSync(spoolPath(), 0o644);
    }
  });

  it('a new spool file is created with mode 0600', async () => {
    await run(await deadPort(), '{"a":1}');
    expect(statSync(spoolPath()).mode & 0o777).toBe(0o600);
  });
});
