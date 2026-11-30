import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../assets/ask.sh'), 'utf8');
let tmp: string;
let server: Server | undefined;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'ask-')); });
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise(r => server!.close(r)); server = undefined; }
  rmSync(tmp, { recursive: true, force: true });
});

function run(port: number, input: string): Promise<{ code: number | null; out: string; ms: number }> {
  const script = join(tmp, 'ask.sh');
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
async function serve(h: Parameters<typeof createServer>[1] & {}): Promise<number> {
  server = createServer(h);
  await new Promise<void>(r => server!.listen(0, '127.0.0.1', r));
  return (server.address() as AddressInfo).port;
}
async function deadPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise(r => s.close(r));
  return port;
}
const spoolPath = () => join(tmp, '0v5rvi5w', 'spool.jsonl');
const reply = (status: number, body?: string) => (req: any, res: any) => {
  req.resume(); req.on('end', () => { res.statusCode = status; res.end(body); });
};

describe('ask.sh', () => {
  it('prints the body on 200 and exits 0', async () => {
    const r = await run(await serve(reply(200, '{"x":1}')), '{"a":1}');
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe('{"x":1}'); // sed leaves one trailing newline
    expect(existsSync(spoolPath())).toBe(false);
  });
  it('prints nothing on 204 and exits 0', async () => {
    const r = await run(await serve(reply(204)), '{"a":1}');
    expect(r).toMatchObject({ code: 0, out: '' });
  });
  it('prints nothing on 500 and exits 0', async () => {
    const r = await run(await serve(reply(500, 'boom')), '{"a":1}');
    expect(r).toMatchObject({ code: 0, out: '' });
  });
  it('service down: exits 0 within 2 s, prints nothing, spools the event', async () => {
    const r = await run(await deadPort(), '{"a":1}');
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    expect(r.ms).toBeLessThan(2000);
    const lines = readFileSync(spoolPath(), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).event).toEqual({ a: 1 });
  });
  it('connection dropped mid-hold: exits 0, prints nothing, does NOT spool', async () => {
    const r = await run(await serve((req, res) => { req.resume(); req.on('end', () => res.destroy()); }), '{"a":1}');
    expect(r).toMatchObject({ code: 0, out: '' });
    expect(existsSync(spoolPath())).toBe(false);
  });
  it('sends ppid and the payload unchanged', async () => {
    let got = { url: '', body: '' };
    const port = await serve((req, res) => {
      let b = ''; req.on('data', d => (b += d));
      req.on('end', () => { got = { url: req.url!, body: b }; res.statusCode = 204; res.end(); });
    });
    await run(port, '{"hook_event_name":"PermissionRequest"}');
    expect(got.body).toBe('{"hook_event_name":"PermissionRequest"}');
    expect(got.url).toMatch(/^\/ask\?ppid=\d+$/);
  });
});
