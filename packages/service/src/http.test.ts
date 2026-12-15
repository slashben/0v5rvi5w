import { afterEach, beforeEach, expect, test, vi, describe } from 'vitest';
import * as http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { RegistryEntry } from './registry.js';
import { SeenFile } from './seen.js';
import { Store } from './store.js';
import { createServer, MAX_HOOK_BODY, writeOrDrop } from './http.js';
import { Asks } from './asks.js';
import { reconcileAsks } from './asktick.js';

let dir: string;
let server: http.Server;
let port: number;
let store: Store;
let entries: RegistryEntry[];
let asks: Asks;

const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
  pid: 11, sessionId: 's-11', cwd: '/w/proj', kind: 'interactive', status: 'idle',
  statusUpdatedAt: 1000, configDir: dir, ...over,
});

async function start(ancestors?: (pid: number) => number[], comm?: (pid: number) => string | undefined, extra: Partial<Parameters<typeof createServer>[0]> = {}) {
  entries = [entry()];
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
  writeFileSync(join(dir, 'projects', 'p', 's-11.jsonl'), '');
  asks = new Asks();
  store = new Store({
    scan: () => entries, seen: new SeenFile(join(dir, 'seen.json')), now: () => 100_000,
    tail: () => [{ kind: 'text', at: 1, text: 'hi' } as any],
    asks: k => asks.views(k), answeredAt: k => asks.answeredAt(k),
  });
  store.refresh();
  mkdirSync(join(dir, 'static'), { recursive: true });
  writeFileSync(join(dir, 'static', 'index.html'), '<h1>idx</h1>');
  server = createServer({
    store, config: { configDirs: [], port: 0, stateDir: dir }, staticDir: join(dir, 'static'),
    ancestors, comm, asks, ...extra,
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'http-')); });
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(r => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

function req(method: string, path: string, opts: { headers?: Record<string, string>; body?: string | Buffer } = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: opts.headers }, res => {
      let b = ''; res.on('data', c => (b += c)); res.on('end', () => resolve({ status: res.statusCode!, body: b }));
    });
    r.on('error', reject);
    r.end(opts.body);
  });
}
const post = (body: unknown, q = '') => req('POST', `/hook${q}`, { body: JSON.stringify(body) });

test('GET /api/events streams a snapshot, then another after a hook changes state', async () => {
  await start();
  const chunks: string[] = [];
  const r = http.get({ host: '127.0.0.1', port, path: '/api/events' }, res => {
    res.setEncoding('utf8'); res.on('data', c => chunks.push(c));
  });
  const until = async (n: number) => { for (let i = 0; i < 100 && chunks.join('').split('event: sessions').length - 1 < n; i++) await new Promise(r => setTimeout(r, 20)); };
  await until(1);
  expect(chunks.join('')).toContain('event: sessions');
  expect(chunks.join('')).toContain('"state":"idle"');
  await post({ session_id: 's-11', hook_event_name: 'UserPromptSubmit' });
  await until(2);
  expect(chunks.join('').split('event: sessions').length - 1).toBe(2);
  expect(chunks.join('')).toContain('"state":"working"');
  r.destroy();
});

test('POST /hook with a PermissionRequest for a known session → 204 and the view becomes waiting', async () => {
  await start();
  const res = await post({ session_id: 's-11', hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
  expect(res.status).toBe(204);
  expect(store.views()[0]).toMatchObject({ state: 'blocked', blockedKind: 'permission' });
});

const comms = (map: Record<number, string>) => (pid: number) => map[pid] ?? 'sh';

test('POST /hook resolves the session through ppid ancestry when session_id is unknown', async () => {
  await start(pid => (pid === 999 ? [500, 11, 1] : []), comms({ 11: 'claude' }));
  const res = await post({ session_id: 'other', hook_event_name: 'PermissionRequest', tool_name: 'Bash' }, '?ppid=999');
  expect(res.status).toBe(204);
  expect(store.views()[0].state).toBe('blocked');
});

test('B1: events from a nested unknown claude are dropped, not applied to the parent', async () => {
  await start(pid => (pid === 999 ? [700, 500, 11, 1] : []), comms({ 700: 'claude', 11: 'claude' }));
  await post({ session_id: 'nested', hook_event_name: 'PermissionRequest', tool_name: 'Bash' }, '?ppid=999');
  expect(store.views()[0].state).toBe('idle');
  await post({ session_id: 'nested', hook_event_name: 'SessionEnd' }, '?ppid=999');
  expect(store.views()).toHaveLength(1);
});

test('B1: a direct child of the session claude with an unknown session_id is applied', async () => {
  await start(pid => (pid === 999 ? [11, 1] : []), comms({ 11: 'claude' }));
  await post({ session_id: 'other', hook_event_name: 'UserPromptSubmit' }, '?ppid=999');
  expect(store.views()[0].state).toBe('working');
});

test('B1: SessionEnd matched only through the pid fallback keeps the session', async () => {
  await start(pid => (pid === 999 ? [11, 1] : []), comms({ 11: 'claude' }));
  await post({ session_id: 'other', hook_event_name: 'SessionEnd' }, '?ppid=999');
  expect(store.views()).toHaveLength(1);
});

test('POST /hook with bad JSON → 204, no crash; body over the limit → 413', async () => {
  await start();
  expect(MAX_HOOK_BODY).toBe(16 * 1024 * 1024);
  expect((await req('POST', '/hook', { body: '{nope' })).status).toBe(204);
  expect((await req('POST', '/hook', { body: Buffer.alloc(MAX_HOOK_BODY + 1, 97) })).status).toBe(413);
  expect((await req('GET', '/api/sessions/11/transcript')).status).toBe(200);
});

test('Host / Origin guard', async () => {
  await start();
  expect((await req('GET', '/', { headers: { Host: 'evil.example' } })).status).toBe(403);
  expect((await req('GET', '/', { headers: { Host: 'localhost:4777', Origin: 'https://evil.example' } })).status).toBe(403);
  expect((await req('GET', '/', { headers: { Host: '127.0.0.1:4777' } })).status).toBe(200);
  expect((await req('GET', '/', { headers: { Host: '[::1]:4777', Origin: 'http://localhost:4777' } })).status).toBe(200);
});

test('transcript route returns items; unknown key → 404', async () => {
  await start();
  const ok = await req('GET', '/api/sessions/11/transcript');
  expect(ok.status).toBe(200);
  expect(JSON.parse(ok.body).items).toHaveLength(1);
  expect((await req('GET', '/api/sessions/99/transcript')).status).toBe(404);
});

test('seen → 204, jump without handler → not available', async () => {
  await start();
  expect((await req('POST', '/api/sessions/11/seen')).status).toBe(204);
  const j = await req('POST', '/api/sessions/11/jump');
  expect(JSON.parse(j.body)).toEqual({ ok: false, reason: 'jump not available' });
});

test('static files, index fallback and path traversal', async () => {
  await start();
  expect((await req('GET', '/')).body).toContain('idx');
  expect((await req('GET', '/some/route')).body).toContain('idx');
  expect((await req('GET', '/../../etc/passwd')).status).toBe(404);
  expect((await req('GET', '/%2e%2e/%2e%2e/etc/passwd')).status).toBe(404);
});

test('POST /hook still answers 204 and logs once when store.hook throws', async () => {
  await start();
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const hook = vi.spyOn(store, 'hook').mockImplementation(() => { throw new Error('boom'); });
  try {
    const res = await post({ session_id: 's-11', hook_event_name: 'Stop' });
    expect(res.status).toBe(204);
    expect(err).toHaveBeenCalledTimes(1);
  } finally { hook.mockRestore(); err.mockRestore(); }
});

test('B3: a 2 MB hook payload (large Write) is accepted and applied', async () => {
  await start();
  const res = await post({ session_id: 's-11', hook_event_name: 'PreToolUse', tool_name: 'Write',
    tool_input: { file_path: '/a', content: 'x'.repeat(2 * 1024 * 1024) } });
  expect(res.status).toBe(204);
  expect(store.views()[0].state).toBe('working');
});

test('onTabs reports each /api/events connection once when it opens and once when it closes', async () => {
  const counts: number[] = [];
  await start(undefined, undefined, { onTabs: c => counts.push(c) });
  const until = async (n: number) => { for (let i = 0; i < 40 && counts.length < n; i++) await new Promise(r => setTimeout(r, 20)); };
  const open = () => http.get({ host: '127.0.0.1', port, path: '/api/events' }, res => res.resume());
  const a = open();
  await until(1);
  const b = open();
  await until(2);
  a.destroy();
  await until(3);
  b.destroy();
  await until(4);
  await new Promise(r => setTimeout(r, 50)); // a second close event of the same connection would show here
  expect(counts).toEqual([1, 2, 1, 0]);
});

test('B5: SSE client that stops reading is destroyed once its buffer passes 1 MB', () => {
  const destroy = vi.fn();
  const res: any = { write: () => false, destroy, socket: { writableLength: 512 * 1024 } };
  expect(writeOrDrop(res, 'x')).toBe(true);
  expect(destroy).not.toHaveBeenCalled();
  res.socket.writableLength = 1024 * 1024 + 1;
  expect(writeOrDrop(res, 'x')).toBe(false);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(writeOrDrop({ write: () => true, destroy, socket: { writableLength: 5e6 } } as any, 'x')).toBe(true);
});

test('B5: SSE client unsubscribes from the store when it disconnects', async () => {
  await start();
  const offs: Array<ReturnType<typeof vi.fn>> = [];
  const orig = store.onChange.bind(store);
  vi.spyOn(store, 'onChange').mockImplementation(fn => { const off = vi.fn(orig(fn)); offs.push(off); return off; });
  const r = http.get({ host: '127.0.0.1', port, path: '/api/events' }, res => res.resume());
  for (let i = 0; i < 100 && offs.length === 0; i++) await new Promise(res => setTimeout(res, 10));
  expect(offs).toHaveLength(1);
  r.destroy();
  for (let i = 0; i < 100 && offs[0].mock.calls.length === 0; i++) await new Promise(res => setTimeout(res, 10));
  expect(offs[0]).toHaveBeenCalled();
});

// --- /ask and answer ---
const KEY = '11';
const permPayload = { session_id: 's-11', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } };
const ctl = () => ({ origin: `http://127.0.0.1:${port}`, 'x-0v5rvi5w': '1', 'content-type': 'application/json' });
const answer = (key: string, body: unknown, headers: Record<string, string> = ctl()) =>
  req('POST', `/api/sessions/${key}/answer`, { headers, body: JSON.stringify(body) });
const ask = (body: unknown, q = '') => fetch(`http://127.0.0.1:${port}/ask${q}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const waitHeld = () => vi.waitFor(() => expect(asks.views(KEY)).toHaveLength(1));

test('/ask holds until answered and returns the decision', async () => {
  await start();
  const pending = ask(permPayload);
  await waitHeld();
  const r = await answer(KEY, { askId: asks.views(KEY)[0].id, behavior: 'allow' });
  expect(JSON.parse(r.body)).toEqual({ ok: true });
  const res = await pending;
  expect(res.status).toBe(200);
  expect((await res.json() as any).hookSpecificOutput.decision.behavior).toBe('allow');
});

test('/ask returns 204 when the tool then runs', async () => {
  await start();
  const pending = ask(permPayload);
  await waitHeld();
  await post({ ...permPayload, hook_event_name: 'PostToolUse' });
  expect((await pending).status).toBe(204);
  expect(asks.views(KEY)).toHaveLength(0);
});

test('/ask returns 204 at once for ExitPlanMode, an unknown session, and bad JSON', async () => {
  await start();
  expect((await ask({ ...permPayload, tool_name: 'ExitPlanMode' })).status).toBe(204);
  expect((await ask({ ...permPayload, session_id: 'nope' })).status).toBe(204);
  expect((await ask('{nope')).status).toBe(204);
  expect(asks.views(KEY)).toHaveLength(0);
});

test('/ask still records the PermissionRequest in the store', async () => {
  await start();
  const pending = ask(permPayload);
  await waitHeld();
  expect(store.views()[0].state).toBe('blocked');
  asks.releaseAll();
  await pending;
});

test('releases the ask when the hook client disconnects', async () => {
  await start();
  const pending = ask(permPayload).catch(() => undefined);
  await waitHeld();
  server.closeAllConnections();
  await vi.waitFor(() => expect(asks.views(KEY)).toHaveLength(0));
  await pending;
});

test('a second answer reports the request is gone', async () => {
  await start();
  const pending = ask(permPayload);
  await waitHeld();
  const a = { askId: asks.views(KEY)[0].id, behavior: 'allow' };
  expect(JSON.parse((await answer(KEY, a)).body)).toEqual({ ok: true });
  await pending;
  expect(JSON.parse((await answer(KEY, a)).body)).toEqual({ ok: false, reason: 'request no longer pending' });
});

test.each([
  ['no origin', () => ({ 'x-0v5rvi5w': '1', 'content-type': 'application/json' })],
  ['other local origin', () => ({ origin: 'http://127.0.0.1:9', 'x-0v5rvi5w': '1', 'content-type': 'application/json' })],
  ['missing header', () => ({ origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' })],
  ['form content type', () => ({ origin: `http://127.0.0.1:${port}`, 'x-0v5rvi5w': '1', 'content-type': 'application/x-www-form-urlencoded' })],
])('answer is refused with 403: %s', async (_n, headers) => {
  await start();
  const pending = ask(permPayload);
  await waitHeld();
  const r = await answer(KEY, { askId: asks.views(KEY)[0].id, behavior: 'allow' }, headers());
  expect(r.status).toBe(403);
  expect(asks.views(KEY)).toHaveLength(1);
  asks.releaseAll();
  await pending;
});

test('answer with a localhost origin is accepted; bad body is a bad request', async () => {
  await start();
  const h = { ...ctl(), origin: `http://localhost:${port}` };
  expect(JSON.parse((await answer(KEY, { nope: 1 }, h)).body)).toEqual({ ok: false, reason: 'bad request' });
  expect(JSON.parse((await req('POST', `/api/sessions/${KEY}/answer`, { headers: h, body: '{x' })).body)).toEqual({ ok: false, reason: 'bad request' });
});

test('answer marks the session seen', async () => {
  await start();
  const spy = vi.spyOn(store, 'markSeen');
  const pending = ask(permPayload);
  await waitHeld();
  await answer(KEY, { askId: asks.views(KEY)[0].id, behavior: 'allow' });
  await pending;
  expect(spy).toHaveBeenCalledWith(KEY);
});

// --- prompt and interrupt ---
const typist = () => ({ prompt: vi.fn(async (_t: string, _clear: () => boolean) => ({ ok: true })), interrupt: vi.fn(async () => ({ ok: true })), clearInput: vi.fn(async () => ({ ok: true })) });
async function startControl(t: ReturnType<typeof typist> | undefined) {
  await start();
  await new Promise(r => server.close(r));
  server = createServer({
    store, config: { configDir: [], port: 0, stateDir: dir } as any, staticDir: join(dir, 'static'), asks,
    control: { typistFor: () => t },
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
}
const act = (what: 'prompt' | 'interrupt', body: unknown, headers: Record<string, string> = ctl()) =>
  req('POST', `/api/sessions/${KEY}/${what}`, { headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const reason = async (p: Promise<{ body: string }>) => JSON.parse((await p).body);

test('prompt: bad request, empty, too long', async () => {
  await startControl(typist());
  expect(await reason(act('prompt', '{x'))).toEqual({ ok: false, reason: 'bad request' });
  expect(await reason(act('prompt', { text: 5 }))).toEqual({ ok: false, reason: 'bad request' });
  expect(await reason(act('prompt', { text: '\x1b\n' }))).toEqual({ ok: false, reason: 'empty prompt' });
  expect(await reason(act('prompt', { text: 'x'.repeat(100_001) }))).toEqual({ ok: false, reason: 'prompt too long' });
});

test('prompt and interrupt: unknown session, no route', async () => {
  await startControl(typist());
  expect(JSON.parse((await req('POST', '/api/sessions/999/prompt', { headers: ctl(), body: '{"text":"a"}' })).body))
    .toEqual({ ok: false, reason: 'session not found' });
  expect(JSON.parse((await req('POST', '/api/sessions/999/interrupt', { headers: ctl(), body: '{}' })).body))
    .toEqual({ ok: false, reason: 'session not found' });
  await startControl(undefined);
  expect(await reason(act('prompt', { text: 'a' }))).toEqual({ ok: false, reason: 'no control route for this session' });
  expect(await reason(act('interrupt', {}))).toEqual({ ok: false, reason: 'no control route for this session' });
});

test('prompt refuses while a request is pending; interrupt needs a working session', async () => {
  const t = typist();
  await startControl(t);
  expect(await reason(act('interrupt', {}))).toEqual({ ok: false, reason: 'session is not working' });
  const pending = ask(permPayload);
  await waitHeld();
  expect(await reason(act('prompt', { text: 'a' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  expect(t.prompt).not.toHaveBeenCalled();
  asks.releaseAll();
  await pending;
});

test('prompt success types the cleaned text and marks seen', async () => {
  const t = typist();
  await startControl(t);
  const spy = vi.spyOn(store, 'markSeen');
  expect(await reason(act('prompt', { text: 'a\x1b[201~b\r\n\n' }))).toEqual({ ok: true });
  expect(t.prompt).toHaveBeenCalledWith('a[201~b', expect.any(Function));
  expect(spy).toHaveBeenCalledWith(KEY);
});

test('interrupt success on a working session', async () => {
  const t = typist();
  await startControl(t);
  await post({ session_id: 's-11', hook_event_name: 'UserPromptSubmit', prompt: 'go' });
  expect(store.views()[0].state).toBe('working');
  const spy = vi.spyOn(store, 'markSeen');
  expect(await reason(act('interrupt', {}))).toEqual({ ok: true });
  expect(t.interrupt).toHaveBeenCalled();
  expect(spy).toHaveBeenCalledWith(KEY);
});

test.each(['prompt', 'interrupt'] as const)('%s is refused with 403 without control headers', async what => {
  const t = typist();
  await startControl(t);
  expect((await act(what, { text: 'a' }, { 'content-type': 'application/json' })).status).toBe(403);
  expect(t.prompt).not.toHaveBeenCalled();
  expect(t.interrupt).not.toHaveBeenCalled();
});

// --- F1: framing protection ---
test('F1: static, API, error and SSE responses forbid framing', async () => {
  await start();
  const heads = (path: string, headers: Record<string, string> = {}) => new Promise<http.IncomingHttpHeaders & { status?: number }>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, headers }, res => { resolve({ ...res.headers, status: res.statusCode }); res.destroy(); });
    r.on('error', reject); r.end();
  });
  for (const [path, headers, status] of [
    ['/', {}, 200], ['/api/sessions/11/transcript', {}, 200], ['/', { Host: 'evil.example' }, 403], ['/api/nope', {}, 404], ['/api/events', {}, 200],
  ] as [string, Record<string, string>, number][]) {
    const h = await heads(path, headers);
    expect(h.status).toBe(status);
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['content-security-policy']).toBe("frame-ancestors 'none'");
  }
});

// --- F4: after a panel answer the session stays blocked until PostToolUse ---
test('F4: after a panel Allow, interrupt is allowed while still blocked; a prompt is refused', async () => {
  const t = typist();
  await startControl(t);
  const pending = ask(permPayload);
  await waitHeld();
  expect(store.views()[0].awaitingAnswer).toBe(true);
  await answer(KEY, { askId: asks.views(KEY)[0].id, behavior: 'allow' });
  await pending;
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: false });
  expect(await reason(act('interrupt', {}))).toEqual({ ok: true });
  expect(await reason(act('prompt', { text: 'next' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  expect(t.prompt).not.toHaveBeenCalled();
});

test('F4: blocked without a panel answer refuses prompt and interrupt', async () => {
  const t = typist();
  await startControl(t);
  await post(permPayload);
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: true });
  expect(await reason(act('prompt', { text: 'a' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  expect(await reason(act('interrupt', {}))).toEqual({ ok: false, reason: 'session is not working' });
  expect(t.prompt).not.toHaveBeenCalled();
  expect(t.interrupt).not.toHaveBeenCalled();
});

// --- T9: every blocking hook event invalidates the panel-answer mark ---
async function panelAllowed(t: ReturnType<typeof typist>) {
  await startControl(t);
  const pending = ask(permPayload);
  await waitHeld();
  await answer(KEY, { askId: asks.views(KEY)[0].id, behavior: 'allow' });
  await pending;
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: false });
}

test('T9: after a panel Allow, an ExitPlanMode request (not held) makes the session await an answer again', async () => {
  const t = typist();
  await panelAllowed(t);
  expect((await ask({ ...permPayload, tool_name: 'ExitPlanMode', tool_input: { plan: 'p' } })).status).toBe(204);
  expect(asks.views(KEY)).toHaveLength(0);
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: true });
  expect(await reason(act('prompt', { text: 'a' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  expect(await reason(act('interrupt', {}))).toEqual({ ok: false, reason: 'session is not working' });
  expect(t.prompt).not.toHaveBeenCalled();
  expect(t.interrupt).not.toHaveBeenCalled();
});

test('T9: after a panel Allow, a PreToolUse for AskUserQuestion on /hook makes the session await an answer again', async () => {
  const t = typist();
  await panelAllowed(t);
  await post({ session_id: 's-11', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: 'q?', header: 'h', options: [{ label: 'a' }], multiSelect: false }] } });
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: true });
  expect(await reason(act('prompt', { text: 'a' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  expect(await reason(act('interrupt', {}))).toEqual({ ok: false, reason: 'session is not working' });
  expect(t.prompt).not.toHaveBeenCalled();
  expect(t.interrupt).not.toHaveBeenCalled();
});

test('T9: after a panel Allow, the matching PostToolUse unblocks and a prompt is accepted', async () => {
  const t = typist();
  await panelAllowed(t);
  await post({ ...permPayload, hook_event_name: 'PostToolUse' });
  expect(store.views()[0]).toMatchObject({ awaitingAnswer: false });
  expect(store.views()[0].state).not.toBe('blocked');
  expect(await reason(act('prompt', { text: 'next' }))).toEqual({ ok: true });
  expect(t.prompt).toHaveBeenCalled();
});

// --- T9 fix: a blocking event newer than the answered ask keeps the session awaiting ---
const auqPre = { session_id: 's-11', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'q?', header: 'h', options: [{ label: 'a' }], multiSelect: false }] } };

test.each([
  ['an unheld ExitPlanMode request', () => ask({ ...permPayload, tool_name: 'ExitPlanMode', tool_input: { plan: 'p' } })],
  ['a PreToolUse for AskUserQuestion on /hook', () => post(auqPre)],
] as const)('T9: held Bash, then %s, then the panel answers Bash: still awaiting an answer', async (_name, newer) => {
  const t = typist();
  await startControl(t);
  const pending = ask(permPayload);
  await waitHeld();
  await newer();
  expect(JSON.parse((await answer(KEY, { askId: asks.views(KEY)[0].id, behavior: 'allow' })).body)).toEqual({ ok: true });
  expect((await pending).status).toBe(200);
  expect(asks.views(KEY)).toHaveLength(0);
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: true });
  expect(await reason(act('prompt', { text: 'a' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  expect(await reason(act('interrupt', {}))).toEqual({ ok: false, reason: 'session is not working' });
  expect(t.prompt).not.toHaveBeenCalled();
});

test('T9: one held ask, answered from the panel: still blocked, prompt refused, interrupt accepted', async () => {
  const t = typist();
  await panelAllowed(t);
  expect(await reason(act('prompt', { text: 'next' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  expect(t.prompt).not.toHaveBeenCalled();
  expect(await reason(act('interrupt', {}))).toEqual({ ok: true });
  expect(t.interrupt).toHaveBeenCalled();
});

test.each(['elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'])(
  'R1: panel Allow, subagent PreToolUse, then a %s Notification: interrupt refused', async type => {
    const t = typist();
    await panelAllowed(t);
    await post({ session_id: 's-11', hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'sub-1', tool_input: { command: 'pwd' } });
    expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: false });
    await post({ session_id: 's-11', hook_event_name: 'Notification', notification_type: type, message: 'input needed' });
    expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: true });
    expect(await reason(act('interrupt', {}))).toEqual({ ok: false, reason: 'session is not working' });
    expect(t.interrupt).not.toHaveBeenCalled();
  });

test('R1: a permission_prompt Notification does not clear the panel-answer mark', async () => {
  const t = typist();
  await panelAllowed(t);
  await post({ session_id: 's-11', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'needs permission' });
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: false });
});

test('R1: stillClear is false while the session is blocked, even after a panel answer', async () => {
  const seen: boolean[] = [];
  const t = typist();
  t.prompt.mockImplementation(async (_text, clear) => {
    seen.push(clear());
    const pending = ask(permPayload);
    await waitHeld();
    seen.push(clear());
    await answer(KEY, { askId: asks.views(KEY)[0].id, behavior: 'allow' });
    await pending;
    expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: false });
    seen.push(clear());
    return { ok: true };
  });
  await startControl(t);
  await reason(act('prompt', { text: 'a' }));
  expect(seen).toEqual([true, false, false]);
});

test('T9: two held asks (main and subagent): answering one leaves the session awaiting the other', async () => {
  const t = typist();
  await startControl(t);
  const main = ask(permPayload);
  await waitHeld();
  const sub = ask({ ...permPayload, agent_id: 'sub-1', tool_input: { command: 'pwd' } });
  await vi.waitFor(() => expect(asks.views(KEY)).toHaveLength(2));
  const [first, second] = asks.views(KEY);
  await answer(KEY, { askId: first.id, behavior: 'allow' });
  await main;
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: true });
  expect(await reason(act('prompt', { text: 'a' }))).toEqual({ ok: false, reason: 'answer the pending request first' });
  await answer(KEY, { askId: second.id, behavior: 'allow' });
  await sub;
  expect(store.views()[0]).toMatchObject({ state: 'blocked', awaitingAnswer: false });
});

// --- F5: the route re-checks right before Enter ---
test('F5: the stillClear callback turns false once the session starts waiting', async () => {
  const seen: boolean[] = [];
  const t = typist();
  t.prompt.mockImplementation(async (_text, clear) => {
    seen.push(clear());
    await post(permPayload);
    seen.push(clear());
    return { ok: true };
  });
  await startControl(t);
  await reason(act('prompt', { text: 'a' }));
  expect(seen).toEqual([true, false]);
});

test('F5: the stillClear callback is false once the session is gone', async () => {
  const seen: boolean[] = [];
  const t = typist();
  t.prompt.mockImplementation(async (_text, clear) => {
    entries = []; store.refresh();
    seen.push(clear());
    return { ok: true };
  });
  await startControl(t);
  await reason(act('prompt', { text: 'a' }));
  expect(seen).toEqual([false]);
});

// --- M2: script endpoints refuse browser requests ---
test('M2: /hook and /ask refuse any request with an Origin header', async () => {
  await start();
  const local = { origin: `http://127.0.0.1:${port}` };
  expect((await req('POST', '/hook', { headers: local, body: JSON.stringify(permPayload) })).status).toBe(403);
  expect(store.views()[0].state).toBe('idle');
  expect((await req('POST', '/ask', { headers: { origin: 'http://localhost:5173' }, body: JSON.stringify(permPayload) })).status).toBe(403);
  expect(asks.views(KEY)).toHaveLength(0);
  expect(store.views()[0].state).toBe('idle');
  expect((await req('POST', '/hook', { body: JSON.stringify(permPayload) })).status).toBe(204);
  expect(store.views()[0].state).toBe('blocked');
});

test('M2: the /ext upgrade is refused with an Origin header and passed on without one', async () => {
  await start();
  await new Promise(r => server.close(r));
  const upgrades: string[] = [];
  server = createServer({
    store, config: { configDirs: [], port: 0, stateDir: dir }, asks,
    onUpgrade: (r, socket) => { upgrades.push(r.url ?? ''); socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); },
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  const upgrade = (headers: Record<string, string>) => new Promise<string>(resolve => {
    const r = http.request({ host: '127.0.0.1', port, path: '/ext', headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers } });
    r.on('response', res => { res.resume(); resolve(`status ${res.statusCode}`); });
    r.on('upgrade', () => resolve('upgraded'));
    r.on('error', () => resolve('destroyed'));
    r.end();
  });
  expect(await upgrade({ origin: `http://127.0.0.1:${port}` })).toBe('destroyed');
  expect(upgrades).toEqual([]);
  expect(await upgrade({})).toBe('status 400');
  expect(upgrades).toEqual(['/ext']);
});

// --- M3: asks follow the session id ---
test('M3: a held ask is released when its key gets another session id', async () => {
  await start();
  const pending = ask(permPayload);
  await waitHeld();
  reconcileAsks(asks, store);
  expect(asks.views(KEY)).toHaveLength(1);
  entries = [entry({ sessionId: 's-new' })];
  store.refresh();
  reconcileAsks(asks, store);
  expect((await pending).status).toBe(204);
});

// --- command list ---
describe('GET /api/sessions/:key/commands', () => {
  async function startCommands(get?: (claude: string, cwd: string, dir: string) => Promise<unknown>) {
    await start();
    await new Promise(r => server.close(r));
    server = createServer({
      store, config: { configDirs: [], port: 0, stateDir: dir }, asks,
      commands: get ? { get: get as any } : undefined, claudePath: pid => `/bin/claude-${pid}`,
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }
  test("looks up with the session's binary, folder and config directory", async () => {
    const get = vi.fn(async () => ({ commands: [{ name: 'compact', description: 'd', argumentHint: '', builtin: true }], available: true }));
    await startCommands(get);
    const r = await req('GET', '/api/sessions/11/commands');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ commands: [{ name: 'compact', description: 'd', argumentHint: '', builtin: true }], available: true });
    expect(get).toHaveBeenCalledWith('/bin/claude-11', '/w/proj', dir);
  });
  test('404 for an unknown session, unavailable when lookups are not wired, refused for a foreign origin', async () => {
    const get = vi.fn(async () => ({ commands: [], available: true }));
    await startCommands(get);
    expect((await req('GET', '/api/sessions/999/commands')).status).toBe(404);
    expect((await req('GET', '/api/sessions/11/commands', { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await req('POST', '/api/sessions/11/commands')).status).toBe(404);
    expect(get).not.toHaveBeenCalled();
    await new Promise(r => server.close(r));
    await startCommands(undefined);
    expect(JSON.parse((await req('GET', '/api/sessions/11/commands')).body)).toEqual({ commands: [], available: false });
  });
});

describe('launch routes', () => {
  type L = NonNullable<Parameters<typeof createServer>[0]['launcher']>;
  let calls: { launch: unknown[]; browse: unknown[]; recent: string[][]; signals: AbortSignal[] };
  async function startLaunch(over: Partial<L> = {}, withLauncher = true) {
    calls = { launch: [], browse: [], recent: [], signals: [] };
    entries = [
      entry({ pid: 11, sessionId: 's-11', cwd: '/w/old', statusUpdatedAt: 1000 }),
      entry({ pid: 12, sessionId: 's-12', cwd: '/w/new', statusUpdatedAt: 3000 }),
      entry({ pid: 13, sessionId: 's-13', cwd: '/w/old', statusUpdatedAt: 2000 }),
    ];
    store = new Store({ scan: () => entries, seen: new SeenFile(join(dir, 'seen.json')), now: () => 100_000, tail: () => [] });
    store.refresh();
    const launcher: L = {
      options: recent => { calls.recent.push(recent); return { configDirs: ['/h/.claude'], models: ['opus'], defaultModel: 'opus', recent, home: '/h' }; },
      launch: async body => { calls.launch.push(body); return { ok: false, reason: 'unknown model' }; },
      browse: async (s, signal) => { calls.browse.push(s); calls.signals.push(signal); return { ok: true, path: '/w/x' }; },
      ...over,
    };
    server = createServer({ store, config: { configDirs: [], port: 0, stateDir: dir }, ...(withLauncher ? { launcher } : {}) });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }
  const ctl = () => ({ origin: `http://127.0.0.1:${port}`, 'x-0v5rvi5w': '1', 'content-type': 'application/json' });

  test('GET options returns the launcher options with recent folders, newest first, no duplicates', async () => {
    await startLaunch();
    const r = await req('GET', '/api/launch/options');
    expect(r.status).toBe(200);
    const views = store.views();
    const newest = [...views].sort((a, b) => b.stateSince - a.stateSince)[0].cwd;
    const o = JSON.parse(r.body);
    expect(o.recent).toHaveLength(2);
    expect(new Set(o.recent)).toEqual(new Set(['/w/old', '/w/new']));
    expect(o.recent[0]).toBe(newest);
    expect(o).toMatchObject({ configDirs: ['/h/.claude'], defaultModel: 'opus', home: '/h' });
  });

  test.each([
    ['no control header', () => ({ origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' })],
    ['no origin', () => ({ 'x-0v5rvi5w': '1', 'content-type': 'application/json' })],
    ['other local origin', () => ({ origin: 'http://127.0.0.1:9', 'x-0v5rvi5w': '1', 'content-type': 'application/json' })],
    ['form content type', () => ({ origin: `http://127.0.0.1:${port}`, 'x-0v5rvi5w': '1', 'content-type': 'application/x-www-form-urlencoded' })],
  ])('POST launch and browse are refused: %s', async (_n, headers) => {
    await startLaunch();
    expect((await req('POST', '/api/launch', { headers: headers(), body: '{}' })).status).toBe(403);
    expect((await req('POST', '/api/launch/browse', { headers: headers(), body: '{}' })).status).toBe(403);
    expect(calls.launch).toHaveLength(0);
    expect(calls.browse).toHaveLength(0);
  });

  test('POST launch hands the parsed body to the launcher and returns its result', async () => {
    await startLaunch();
    const body = { configDir: '/h/.claude', cwd: '/w/proj', model: 'gpt', name: '', extraArgs: '' };
    const r = await req('POST', '/api/launch', { headers: ctl(), body: JSON.stringify(body) });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: 'unknown model' });
    expect(calls.launch).toEqual([body]);
  });

  test('review focus 3: a body that is not JSON reaches the launcher as undefined', async () => {
    await startLaunch();
    await req('POST', '/api/launch', { headers: ctl(), body: '{oops' });
    expect(calls.launch).toEqual([undefined]);
  });

  test('POST browse passes start through and returns the result', async () => {
    await startLaunch();
    const r = await req('POST', '/api/launch/browse', { headers: ctl(), body: JSON.stringify({ start: '/w/proj' }) });
    expect(JSON.parse(r.body)).toEqual({ ok: true, path: '/w/x' });
    expect(calls.browse).toEqual(['/w/proj']);
    await req('POST', '/api/launch/browse', { headers: ctl(), body: 'junk' });
    expect(calls.browse).toEqual(['/w/proj', undefined]);
  });

  test('closing the request while the dialog is open aborts it', async () => {
    let aborted!: () => void;
    const gone = new Promise<void>(r => { aborted = r; });
    await startLaunch({
      browse: (_s, signal) => new Promise(() => { signal.addEventListener('abort', () => aborted()); calls.signals.push(signal); }),
    });
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/launch/browse', headers: ctl() });
    r.on('error', () => { /* destroyed below */ });
    r.end('{}');
    for (let i = 0; i < 100 && calls.signals.length === 0; i++) await new Promise(res => setTimeout(res, 10));
    r.destroy();
    await gone;
    expect(calls.signals[0].aborted).toBe(true);
  });

  test('a finished browse does not abort its signal', async () => {
    await startLaunch();
    await req('POST', '/api/launch/browse', { headers: ctl(), body: '{}' });
    await new Promise(res => setTimeout(res, 30));
    expect(calls.signals[0].aborted).toBe(false);
  });

  test('without a launcher the routes do not exist', async () => {
    await startLaunch({}, false);
    expect((await req('GET', '/api/launch/options')).status).toBe(404);
    expect((await req('POST', '/api/launch', { headers: ctl(), body: '{}' })).status).toBe(404);
    expect((await req('POST', '/api/launch/browse', { headers: ctl(), body: '{}' })).status).toBe(404);
  });
});

describe('resume routes', () => {
  type R = NonNullable<Parameters<typeof createServer>[0]['resume']>;
  let posted: unknown[];
  const list = { workspaces: [{ cwd: '/w/a', lastActive: 5, sessions: [] }], models: ['opus'], home: '/h' };
  async function startResume(withResume = true) {
    posted = [];
    entries = [entry()];
    store = new Store({ scan: () => entries, seen: new SeenFile(join(dir, 'seen.json')), now: () => 100_000, tail: () => [] });
    store.refresh();
    const resume: R = { list: () => list, resume: async body => { posted.push(body); return { ok: false, reason: 'session not found' }; } };
    server = createServer({ store, config: { configDirs: [], port: 0, stateDir: dir }, ...(withResume ? { resume } : {}) });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }
  const ctl = () => ({ origin: `http://127.0.0.1:${port}`, 'x-0v5rvi5w': '1', 'content-type': 'application/json' });

  test('GET sessions returns the list', async () => {
    await startResume();
    const r = await req('GET', '/api/resume/sessions');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual(list);
  });
  test('POST without the control headers is refused', async () => {
    await startResume();
    expect((await req('POST', '/api/resume', { headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
    expect(posted).toHaveLength(0);
  });
  test('POST hands the parsed body over and returns the result', async () => {
    await startResume();
    const r = await req('POST', '/api/resume', { headers: ctl(), body: JSON.stringify({ sessionId: 'x', model: '' }) });
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: 'session not found' });
    await req('POST', '/api/resume', { headers: ctl(), body: '{oops' });
    expect(posted).toEqual([{ sessionId: 'x', model: '' }, undefined]);
  });
  test('without resume deps the routes do not exist', async () => {
    await startResume(false);
    expect((await req('GET', '/api/resume/sessions')).status).toBe(404);
    expect((await req('POST', '/api/resume', { headers: ctl(), body: '{}' })).status).toBe(404);
  });
});

describe('quit route', () => {
  const quit = vi.fn(async (_key: string) => ({ ok: false, reason: 'already quitting' }) as { ok: boolean; reason?: string });
  async function startQuit(withQuitter = true) {
    quit.mockClear();
    await start();
    await new Promise(r => server.close(r));
    server = createServer({ store, config: { configDirs: [], port: 0, stateDir: dir }, ...(withQuitter ? { quitter: { quit } } : {}) });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }
  const post = (headers: Record<string, string>) => req('POST', `/api/sessions/${KEY}/quit`, { headers, body: '{}' });

  test('refuses without the control headers', async () => {
    await startQuit();
    expect((await post({ 'content-type': 'application/json' })).status).toBe(403);
    expect((await post({ ...ctl(), origin: 'http://evil.example' })).status).toBe(403);
    expect(quit).not.toHaveBeenCalled();
  });

  test("returns the quitter's result", async () => {
    await startQuit();
    const r = await post(ctl());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: 'already quitting' });
    expect(quit).toHaveBeenCalledWith(KEY);
  });

  test('without a quitter', async () => {
    await startQuit(false);
    expect(await reason(post(ctl()))).toEqual({ ok: false, reason: 'no control route for this session' });
  });

  test('does not mark the session seen; GET is not a quit', async () => {
    await startQuit();
    quit.mockResolvedValueOnce({ ok: true });
    const spy = vi.spyOn(store, 'markSeen');
    expect(await reason(post(ctl()))).toEqual({ ok: true });
    expect(spy).not.toHaveBeenCalled();
    await req('GET', `/api/sessions/${KEY}/quit`, { headers: ctl() });
    expect(quit).toHaveBeenCalledTimes(1);
  });
});

describe('remote route', () => {
  const connect = vi.fn(async (_key: string) => ({ ok: false, reason: 'already connecting' }) as { ok: boolean; reason?: string });
  async function startRemote(withConnector = true) {
    connect.mockClear();
    await start();
    await new Promise(r => server.close(r));
    server = createServer({ store, config: { configDirs: [], port: 0, stateDir: dir }, ...(withConnector ? { connector: { connect } } : {}) });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }
  const post = (headers: Record<string, string>) => req('POST', `/api/sessions/${KEY}/remote`, { headers, body: '{}' });

  test('refuses without the control headers', async () => {
    await startRemote();
    expect((await post({ 'content-type': 'application/json' })).status).toBe(403);
    expect((await post({ ...ctl(), origin: 'http://evil.example' })).status).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  test("returns the connector's result", async () => {
    await startRemote();
    const r = await post(ctl());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: 'already connecting' });
    expect(connect).toHaveBeenCalledWith(KEY);
  });

  test('without a connector', async () => {
    await startRemote(false);
    expect(await reason(post(ctl()))).toEqual({ ok: false, reason: 'no control route for this session' });
  });

  test('an unknown session key goes to the connector and its refusal comes back', async () => {
    await startRemote();
    connect.mockResolvedValueOnce({ ok: false, reason: 'session not found' });
    const r = await req('POST', '/api/sessions/nope/remote', { headers: ctl(), body: '{}' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: 'session not found' });
    expect(connect).toHaveBeenCalledWith('nope');
  });

  test('a connection closed before the answer: the connect runs to the end and the server keeps serving', async () => {
    await startRemote();
    let finish!: (r: { ok: boolean }) => void;
    connect.mockReturnValueOnce(new Promise(r => { finish = r; }));
    const closed = new Promise<void>(resolve => {
      const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/sessions/${KEY}/remote`, headers: ctl() });
      r.on('error', () => resolve());
      r.end('{}');
      const wait = setInterval(() => { if (connect.mock.calls.length) { clearInterval(wait); r.destroy(); } }, 5);
    });
    await closed;
    await new Promise(r => setTimeout(r, 30));
    finish({ ok: true });
    await new Promise(r => setTimeout(r, 30));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(await reason(post(ctl()))).toEqual({ ok: false, reason: 'already connecting' });
  });

  test('does not mark the session seen; GET is not a connect', async () => {
    await startRemote();
    connect.mockResolvedValueOnce({ ok: true });
    const spy = vi.spyOn(store, 'markSeen');
    expect(await reason(post(ctl()))).toEqual({ ok: true });
    expect(spy).not.toHaveBeenCalled();
    await req('GET', `/api/sessions/${KEY}/remote`, { headers: ctl() });
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe('workspace routes', () => {
  const ws = {
    git: vi.fn(async (_root: string) => ({ repo: false }) as const),
    tree: vi.fn(async (_root: string, _dir: string, _all: boolean) => ({ entries: [{ name: 'a', type: 'file' as const }], more: 0 }) as { entries: { name: string; type: 'file' | 'dir' }[]; more: number } | undefined),
    file: vi.fn((_root: string, _path: string) => ({ kind: 'text', text: '<script>x</script>', size: 17 }) as const),
    diff: vi.fn(async (_root: string, _path: string) => ({ diff: '@@', truncated: false })),
    resolve: vi.fn(async (_root: string, c: string[]) => c.map(() => null)),
  };
  async function startWs(workspaces: unknown = ws) {
    for (const f of Object.values(ws)) f.mockClear();
    await start();
    await new Promise(r => server.close(r));
    server = createServer({ store, config: { configDirs: [], port: 0, stateDir: dir }, ...(workspaces ? { workspaces: workspaces as typeof ws } : {}) });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }
  const H = { 'x-0v5rvi5w': '1' };
  const get = (path: string, headers: Record<string, string> = H) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path, headers }, res => {
        let b = ''; res.on('data', c => (b += c)); res.on('end', () => resolve({ status: res.statusCode!, body: b, headers: res.headers }));
      }).on('error', reject);
    });
  const ROOT = encodeURIComponent('/w/proj');
  const GETS = [`/api/workspaces/git?root=${ROOT}`, `/api/workspaces/tree?root=${ROOT}`, `/api/workspaces/file?root=${ROOT}&path=a`, `/api/workspaces/diff?root=${ROOT}&path=a`];
  const called = () => Object.values(ws).some(f => f.mock.calls.length > 0);

  test('refuse a request without the header', async () => {
    await startWs();
    for (const p of GETS) expect((await get(p, {})).status).toBe(403);
    for (const p of GETS) expect((await get(p, { 'x-0v5rvi5w': '0' })).status).toBe(403);
    expect(called()).toBe(false);
  });

  test('refuse a non-local host', async () => {
    await startWs();
    for (const p of GETS) expect((await get(p, { ...H, host: 'evil.example' })).status).toBe(403);
    expect(called()).toBe(false);
  });

  test('accept only the exact folder of a running session', async () => {
    await startWs();
    for (const root of ['/w', '/w/proj/', '/w/proj/sub', '/w/pro', '']) {
      for (const what of ['git', 'tree', 'file', 'diff']) {
        expect((await get(`/api/workspaces/${what}?root=${encodeURIComponent(root)}&path=a`)).status).toBe(404);
      }
    }
    expect((await get('/api/workspaces/git')).status).toBe(404);
    expect(called()).toBe(false);
    entries = [];
    store.refresh();
    expect((await get(GETS[0])).status).toBe(404);
  });

  test('git summary', async () => {
    await startWs();
    const r = await get(GETS[0]);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ repo: false });
    expect(ws.git).toHaveBeenCalledWith('/w/proj');
  });

  test('tree decodes the folder and the all flag', async () => {
    await startWs();
    await get(`/api/workspaces/tree?root=${ROOT}&dir=a%20b%23c%26d&all=1`);
    expect(ws.tree).toHaveBeenLastCalledWith('/w/proj', 'a b#c&d', true);
    const r = await get(`/api/workspaces/tree?root=${ROOT}`);
    expect(ws.tree).toHaveBeenLastCalledWith('/w/proj', '', false);
    expect(JSON.parse(r.body)).toEqual({ entries: [{ name: 'a', type: 'file' }], more: 0 });
    ws.tree.mockResolvedValueOnce(undefined);
    expect((await get(`/api/workspaces/tree?root=${ROOT}&dir=nope`)).status).toBe(404);
  });

  test('file and diff are JSON that a browser will not sniff', async () => {
    await startWs();
    const f = await get(`/api/workspaces/file?root=${ROOT}&path=${encodeURIComponent('src/ü #?&%.ts')}`);
    expect(ws.file).toHaveBeenCalledWith('/w/proj', 'src/ü #?&%.ts');
    expect(f.headers['content-type']).toBe('application/json');
    expect(f.headers['x-content-type-options']).toBe('nosniff');
    expect(JSON.parse(f.body)).toEqual({ kind: 'text', text: '<script>x</script>', size: 17 });
    const d = await get(`/api/workspaces/diff?root=${ROOT}&path=a.ts`);
    expect(ws.diff).toHaveBeenCalledWith('/w/proj', 'a.ts');
    expect(d.headers['x-content-type-options']).toBe('nosniff');
    expect(JSON.parse(d.body)).toEqual({ diff: '@@', truncated: false });
  });

  test('other methods and unknown names are not routes', async () => {
    await startWs();
    expect((await req('POST', `/api/workspaces/file?root=${ROOT}&path=a`, { headers: ctl(), body: '{}' })).status).toBe(404);
    expect((await get(`/api/workspaces/nope?root=${ROOT}`)).status).toBe(404);
    expect(called()).toBe(false);
  });

  const resolve = (body: unknown, headers: Record<string, string> = ctl(), key = KEY) =>
    req('POST', `/api/sessions/${key}/resolve`, { headers, body: JSON.stringify(body) });

  test('resolve needs the control headers', async () => {
    await startWs();
    expect((await resolve({ candidates: ['a'] }, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await resolve({ candidates: ['a'] }, { ...ctl(), origin: 'http://evil.example' })).status).toBe(403);
    expect(ws.resolve).not.toHaveBeenCalled();
  });

  test('resolve validates the body', async () => {
    await startWs();
    expect((await resolve({ candidates: ['a'] }, ctl(), 'nope')).status).toBe(404);
    for (const bad of [{}, { candidates: 'a' }, { candidates: [1] }, { candidates: Array(51).fill('a') }, { candidates: ['a'.repeat(501)] }]) {
      expect((await resolve(bad)).status).toBe(400);
    }
    expect((await req('POST', `/api/sessions/${KEY}/resolve`, { headers: ctl(), body: 'not json' })).status).toBe(400);
    expect(ws.resolve).not.toHaveBeenCalled();
  });

  test("resolve answers for the session's folder", async () => {
    await startWs();
    ws.resolve.mockResolvedValueOnce([{ kind: 'file', path: 'a.ts', line: 3 }, null] as never);
    const r = await resolve({ candidates: ['a.ts:3', 'x'.repeat(500)] });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ results: [{ kind: 'file', path: 'a.ts', line: 3 }, null] });
    expect(ws.resolve).toHaveBeenCalledWith('/w/proj', ['a.ts:3', 'x'.repeat(500)]);
    expect((await resolve({ candidates: Array(50).fill('a') })).status).toBe(200);
  });

  test('without the dependency the routes do not exist', async () => {
    await startWs(null);
    for (const p of GETS) expect((await get(p)).status).toBe(404);
    expect((await resolve({ candidates: ['a'] })).status).toBe(404);
  });

  test('a real Workspaces reads a file below a session folder and nothing above it', async () => {
    const { Workspaces } = await import('./workspaces.js');
    const { Git } = await import('./git.js');
    const folder = join(dir, 'proj');
    mkdirSync(join(folder, 'src'), { recursive: true });
    writeFileSync(join(folder, 'src', 'a.ts'), 'const a = 1;\n');
    writeFileSync(join(dir, 'secret'), 's');
    await startWs(new Workspaces(new Git(async () => { throw new Error('no git'); })));
    entries = [entry({ cwd: folder })];
    store.refresh();
    const root = encodeURIComponent(folder);
    expect(JSON.parse((await get(`/api/workspaces/file?root=${root}&path=src%2Fa.ts`)).body)).toEqual({ kind: 'text', text: 'const a = 1;\n', size: 13 });
    expect(JSON.parse((await get(`/api/workspaces/file?root=${root}&path=..%2Fsecret`)).body)).toEqual({ kind: 'error', reason: 'File not found' });
    expect(JSON.parse((await get(`/api/workspaces/tree?root=${root}`)).body)).toEqual({ entries: [{ name: 'src', type: 'dir' }], more: 0 });
    expect(JSON.parse((await get(`/api/workspaces/git?root=${root}`)).body)).toEqual({ repo: false });
    expect(JSON.parse((await get(`/api/workspaces/diff?root=${root}&path=src%2Fa.ts`)).body)).toEqual({ kind: 'error', reason: 'File not found' });
  });

  test('a real Workspaces refuses a diff path that is not a plain path below the root', async () => {
    const { Workspaces } = await import('./workspaces.js');
    const { Git } = await import('./git.js');
    const asked: string[] = [];
    const git = new Git(async args => { if (args[0] === 'diff') asked.push(args[args.length - 1]); return { code: 0, stdout: Buffer.from('') }; });
    await startWs(new Workspaces(git));
    for (const p of ['.', './', 'a/./b', '', '..', 'a/../b', '/etc/passwd', '.git/config', 'a/.git/x', 'a//b']) {
      const r = await get(`/api/workspaces/diff?root=${ROOT}&path=${encodeURIComponent(p)}`);
      expect(JSON.parse(r.body), p).toEqual({ kind: 'error', reason: 'File not found' });
    }
    expect(asked).toEqual([]);
    expect(JSON.parse((await get(`/api/workspaces/diff?root=${ROOT}&path=src%2Fa.ts`)).body)).toEqual({ diff: '', truncated: false });
    expect(asked).toEqual(['src/a.ts']);
  });
});

describe('health route', () => {
  let asked: number;
  const health = { version: '0.1.0', node: '20.11.0', checks: [{ id: 'tmux', status: 'ok' as const, text: 'tmux 3.4 at /usr/bin/tmux', path: '/usr/bin/tmux' }] };
  async function startHealth(withHealth = true) {
    asked = 0;
    entries = [entry()];
    store = new Store({ scan: () => entries, seen: new SeenFile(join(dir, 'seen.json')), now: () => 100_000, tail: () => [] });
    store.refresh();
    server = createServer({
      store, config: { configDirs: [], port: 0, stateDir: dir },
      ...(withHealth ? { health: async () => { asked++; return health; } } : {}),
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  }
  test('GET /api/health returns the health object as JSON', async () => {
    await startHealth();
    const r = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('application/json');
    expect(await r.json()).toEqual(health);
  });
  test('GET /api/health is 404 without a health dep', async () => {
    await startHealth(false);
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(404);
  });
  test('health is computed on each request', async () => {
    await startHealth();
    await fetch(`http://127.0.0.1:${port}/api/health`);
    await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(asked).toBe(2);
  });
});

describe('settings routes', () => {
  const VIEW = { values: { defaultWorkspace: '', configDirs: ['~/.claude'], port: 4777 }, runningPort: 4777, notes: [] };
  const stub = () => ({ view: vi.fn(() => VIEW), save: vi.fn((_b: unknown) => ({ ok: true as const, view: VIEW })) });
  const url = () => `http://127.0.0.1:${port}/api/settings`;

  test('GET /api/settings answers the view to the dashboard page', async () => {
    const settings = stub();
    await start(undefined, undefined, { settings });
    const r = await fetch(url(), { headers: { 'x-0v5rvi5w': '1' } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(VIEW);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('GET /api/settings without the header is refused', async () => {
    const settings = stub();
    await start(undefined, undefined, { settings });
    expect((await fetch(url())).status).toBe(403);
    expect(settings.view).not.toHaveBeenCalled();
  });

  test('POST /api/settings passes the parsed body to save and answers its result', async () => {
    const settings = stub();
    await start(undefined, undefined, { settings });
    const body = { port: 4780, configDirs: ['~/a'], defaultWorkspace: '' };
    const r = await fetch(url(), { method: 'POST', headers: ctl(), body: JSON.stringify(body) });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, view: VIEW });
    expect(settings.save).toHaveBeenCalledWith(body);
  });

  test.each([
    ['no origin', (h: Record<string, string>) => { delete h.origin; }],
    ['another origin', (h: Record<string, string>) => { h.origin = 'http://evil.example'; }],
    ['no x-0v5rvi5w', (h: Record<string, string>) => { delete h['x-0v5rvi5w']; }],
    ['text/plain', (h: Record<string, string>) => { h['content-type'] = 'text/plain'; }],
  ])('POST /api/settings is refused: %s', async (_name, change) => {
    const settings = stub();
    await start(undefined, undefined, { settings });
    const headers = ctl();
    change(headers);
    const r = await fetch(url(), { method: 'POST', headers, body: '{}' });
    expect(r.status).toBe(403);
    expect(settings.save).not.toHaveBeenCalled();
  });

  test('POST /api/settings with a body that is not JSON calls save with undefined', async () => {
    const settings = stub();
    await start(undefined, undefined, { settings });
    await fetch(url(), { method: 'POST', headers: ctl(), body: '{ nope' });
    expect(settings.save).toHaveBeenCalledWith(undefined);
  });

  test('without the settings dep the routes are 404', async () => {
    await start();
    expect((await fetch(url(), { headers: { 'x-0v5rvi5w': '1' } })).status).toBe(404);
    expect((await fetch(url(), { method: 'POST', headers: ctl(), body: '{}' })).status).toBe(404);
  });

  test('a hook event for a session the service does not list is dropped', async () => {
    await start();
    const r = await post({ session_id: 'from-a-removed-folder', hook_event_name: 'UserPromptSubmit', cwd: '/elsewhere' });
    expect(r.status).toBe(204);
    expect(store.views()).toHaveLength(1);
    expect(store.views()[0].state).toBe('idle');
  });
});

describe('restore routes', () => {
  type R = NonNullable<Parameters<typeof createServer>[0]['restore']>;
  let calls: { ended: [string, unknown][]; remove: string[][]; viewed: string[][] };
  const view = { sessions: [{ sessionId: 'a', restorable: true }], home: '/h' };
  function fake(): R {
    calls = { ended: [], remove: [], viewed: [] };
    return {
      list: {
        ended: (id, reason) => { calls.ended.push([id, reason]); },
        remove: ids => { calls.remove.push(ids); },
        entries: () => [{ sessionId: 'a', lastSeenAt: 1 }, { sessionId: 'b', lastSeenAt: 2 }],
      },
      view: ids => { calls.viewed.push(ids); return view; },
    };
  }
  const ctl = () => ({ origin: `http://127.0.0.1:${port}`, 'x-0v5rvi5w': '1', 'content-type': 'application/json' });

  test("GET /api/restore returns the view of the list's IDs", async () => {
    await start(undefined, undefined, { restore: fake() });
    const r = await req('GET', '/api/restore');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual(view);
    expect(calls.viewed).toEqual([['a', 'b']]);
  });
  test('POST /api/restore/forget is refused without control headers', async () => {
    await start(undefined, undefined, { restore: fake() });
    const r = await req('POST', '/api/restore/forget', { headers: { 'content-type': 'application/json' }, body: '{"sessionIds":["a"]}' });
    expect(r.status).toBe(403);
    expect(calls.remove).toEqual([]);
  });
  test('POST /api/restore/forget removes the posted string IDs', async () => {
    await start(undefined, undefined, { restore: fake() });
    const r = await req('POST', '/api/restore/forget', { headers: ctl(), body: JSON.stringify({ sessionIds: ['a', 7, 'b'] }) });
    expect(JSON.parse(r.body)).toEqual({ ok: true });
    expect(calls.remove).toEqual([['a', 'b']]);
  });
  test('POST /api/restore/forget with a bad body', async () => {
    await start(undefined, undefined, { restore: fake() });
    const r = await req('POST', '/api/restore/forget', { headers: ctl(), body: '{oops' });
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: 'bad request' });
    expect(calls.remove).toEqual([]);
  });
  test('without restore deps the routes do not exist', async () => {
    await start();
    expect((await req('GET', '/api/restore')).status).toBe(404);
  });
  test('a SessionEnd hook calls ended with its session_id and reason, known session or not', async () => {
    await start(undefined, undefined, { restore: fake() });
    await post({ session_id: 'unknown-id', hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });
    await post({ session_id: 's-11', hook_event_name: 'SessionEnd', reason: 'other' });
    expect(calls.ended).toEqual([['unknown-id', 'prompt_input_exit'], ['s-11', 'other']]);
  });
  test('other hooks do not call ended', async () => {
    await start(undefined, undefined, { restore: fake() });
    await post({ session_id: 's-11', hook_event_name: 'Stop' });
    expect(calls.ended).toEqual([]);
  });
  test("a successful quit removes the session's ID; a failed one does not", async () => {
    const quit = vi.fn(async (_key: string) => ({ ok: true }) as { ok: boolean; reason?: string });
    await start(undefined, undefined, { restore: fake(), quitter: { quit } });
    const key = store.views()[0].key;
    await req('POST', `/api/sessions/${key}/quit`, { headers: ctl(), body: '{}' });
    expect(calls.remove).toEqual([['s-11']]);
    quit.mockResolvedValueOnce({ ok: false, reason: 'already quitting' });
    await req('POST', `/api/sessions/${key}/quit`, { headers: ctl(), body: '{}' });
    expect(calls.remove).toEqual([['s-11']]);
  });
  test('the ID is read before the quit runs (the store forgets the session during it)', async () => {
    const quit = vi.fn(async (_key: string) => { entries = []; store.refresh(); return { ok: true }; });
    await start(undefined, undefined, { restore: fake(), quitter: { quit } });
    await req('POST', `/api/sessions/${store.views()[0].key}/quit`, { headers: ctl(), body: '{}' });
    expect(calls.remove).toEqual([['s-11']]);
  });
});

describe('voice routes', () => {
  const VIEW = { engine: 'browser' as const, nemotron: { state: 'absent' as const } };
  const OK = { ok: true as const, view: VIEW };
  const stub = () => ({
    view: vi.fn(() => VIEW), setEngine: vi.fn((_b: unknown) => OK), add: vi.fn(() => OK),
    cancel: vi.fn(async () => OK), remove: vi.fn(async () => OK),
  });
  const url = (p = '') => `http://127.0.0.1:${port}/api/voice${p}`;

  test('GET /api/voice answers the view to the dashboard page only', async () => {
    const voice = stub();
    await start(undefined, undefined, { voice });
    expect((await fetch(url())).status).toBe(403);
    expect(voice.view).not.toHaveBeenCalled();
    const r = await fetch(url(), { headers: { 'x-0v5rvi5w': '1' } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(VIEW);
  });

  test('POST /api/voice/engine passes the body on', async () => {
    const voice = stub();
    await start(undefined, undefined, { voice });
    const r = await fetch(url('/engine'), { method: 'POST', headers: ctl(), body: JSON.stringify({ engine: 'nemotron' }) });
    expect(await r.json()).toEqual(OK);
    expect(voice.setEngine).toHaveBeenCalledWith({ engine: 'nemotron' });
  });

  test.each(['add', 'cancel', 'remove'] as const)('POST /api/voice/%s calls it and answers its result', async what => {
    const voice = stub();
    await start(undefined, undefined, { voice });
    const r = await fetch(url(`/${what}`), { method: 'POST', headers: ctl(), body: '{}' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(OK);
    expect(voice[what]).toHaveBeenCalledTimes(1);
  });

  const paths = ['engine', 'add', 'cancel', 'remove'] as const;
  const changes: Array<[string, (h: Record<string, string>) => void]> = [
    ['no origin', h => { delete h.origin; }],
    ['another origin', h => { h.origin = 'http://evil.example'; }],
    ['no x-0v5rvi5w', h => { delete h['x-0v5rvi5w']; }],
  ];
  test.each(paths.flatMap(p => changes.map(([n, c]) => [p, n, c] as const)))('POST /api/voice/%s is refused: %s', async (path, _n, change) => {
    const voice = stub();
    await start(undefined, undefined, { voice });
    const headers = ctl();
    change(headers);
    const r = await fetch(url(`/${path}`), { method: 'POST', headers, body: '{}' });
    expect(r.status).toBe(403);
    for (const f of Object.values(voice)) expect(f).not.toHaveBeenCalled();
  });

  test('without the voice dep the routes are 404', async () => {
    await start();
    expect((await fetch(url(), { headers: { 'x-0v5rvi5w': '1' } })).status).toBe(404);
    expect((await fetch(url('/add'), { method: 'POST', headers: ctl(), body: '{}' })).status).toBe(404);
  });
});

describe('the audio socket upgrade', () => {
  const upgrade = (path: string, headers: Record<string, string>) => new Promise<string>(resolve => {
    const r = http.request({ host: '127.0.0.1', port, path, headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers } });
    r.on('response', res => { res.on('error', () => {}); res.resume(); resolve(`status ${res.statusCode}`); });
    r.on('upgrade', () => resolve('upgraded'));
    r.on('error', () => resolve('destroyed'));
    r.end();
  });
  let voice: string[];
  let ext: string[];
  const both = () => {
    voice = []; ext = [];
    return start(undefined, undefined, {
      onUpgrade: (r, socket) => { ext.push(r.url ?? ''); socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); },
      onVoiceUpgrade: (r, socket) => { voice.push(r.url ?? ''); socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); },
    });
  };

  test("the dashboard's own page may open it, under either local name", async () => {
    await both();
    expect(await upgrade('/api/voice/stream', { origin: `http://127.0.0.1:${port}` })).toBe('status 400');
    expect(await upgrade('/api/voice/stream', { origin: `http://localhost:${port}` })).toBe('status 400');
    expect(voice).toEqual(['/api/voice/stream', '/api/voice/stream']);
    expect(ext).toEqual([]);
  });

  test.each([
    ['no origin', {}],
    ['another site', { origin: 'http://evil.test' }],
    ['another local port', { origin: 'http://127.0.0.1:1' }],
    ['https on the same port', { origin: 'https://127.0.0.1:PORT' }],
    ['a foreign host header', { origin: 'http://127.0.0.1:PORT', host: 'evil.test' }],
  ] as Array<[string, Record<string, string>]>)('it is refused: %s', async (_n, headers) => {
    await both();
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, v.replace('PORT', String(port))]));
    expect(await upgrade('/api/voice/stream', h)).toBe('destroyed');
    expect(voice).toEqual([]);
    expect(ext).toEqual([]);
  });

  test('it does not exist without the voice dep, even for the page', async () => {
    ext = [];
    await start(undefined, undefined, { onUpgrade: r => { ext.push(r.url ?? ''); } });
    expect(await upgrade('/api/voice/stream', { origin: `http://127.0.0.1:${port}` })).toBe('destroyed');
    expect(ext).toEqual([]);
  });

  test('the extension path keeps its rule: no Origin at all', async () => {
    await both();
    expect(await upgrade('/ext', {})).toBe('status 400');
    expect(await upgrade('/ext', { origin: `http://127.0.0.1:${port}` })).toBe('destroyed');
    expect(ext).toEqual(['/ext']);
    expect(voice).toEqual([]);
  });
});
