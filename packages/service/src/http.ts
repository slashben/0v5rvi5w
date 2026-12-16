import * as http from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { DIALOG_NOTIFICATIONS, holdable, type Answer, type HookPayload } from '@0v5rvi5w/core';
import type { Asks } from './asks.js';
import { claudePathFor, type Commands } from './commands.js';
import type { Config } from './config.js';
import type { Control } from './control.js';
import type { Launcher } from './launch.js';
import type { ResumeList, RestoreView } from './history.js';
import type { RestoreList } from './restorelist.js';
import { ancestors as realAncestors, comm as realComm } from './proctree.js';
import { logEvent } from './spool.js';
import { cleanPrompt, MAX_PROMPT } from './tmux.js';
import type { Connector } from './connect.js';
import type { Quitter } from './quit.js';
import { MAX_CANDIDATE_LENGTH, MAX_CANDIDATES } from './resolve.js';
import type { Workspaces } from './workspaces.js';
import type { SessionView, Store } from './store.js';

import type { Health } from './checks.js';
import type { Settings } from './settings.js';
import type { Voice } from './voice/voice.js';

export interface JumpResult { ok: boolean; reason?: string }
export interface ServerDeps {
  store: Store; config: Config; staticDir?: string;
  /** Told the number of open event streams (browser tabs) each time one opens or closes. */
  onTabs?: (count: number) => void;
  jump?: (key: string) => Promise<JumpResult>;
  asks?: Asks;
  control?: Pick<Control, 'typistFor'>;
  commands?: Pick<Commands, 'get'>;
  /** Ends a session by typing /quit into it. */
  quitter?: Pick<Quitter, 'quit'>;
  /** Turns Remote Control on by typing /remote-control into a session. */
  connector?: Pick<Connector, 'connect'>;
  /** Read-only access to the folders of running sessions; without it the workspace routes do not exist. */
  workspaces?: Pick<Workspaces, 'git' | 'tree' | 'file' | 'diff' | 'resolve'>;
  /** Starts new sessions in a terminal window; without it the launch routes do not exist. */
  launcher?: Pick<Launcher, 'options' | 'launch' | 'browse'>;
  /** Lists closed sessions and resumes one in a terminal window; without it the resume routes do not exist. */
  resume?: { list(): ResumeList; resume(body: unknown): Promise<JumpResult> };
  /** Sessions to offer after a restart; without it the restore routes do not exist. */
  restore?: { list: Pick<RestoreList, 'ended' | 'remove' | 'entries'>; view(ids: string[]): RestoreView };
  /** The service's own view of its dependencies, computed per request; `doctor` compares it with the shell's. */
  health?: () => Promise<Health>;
  /** The config file's settings, read and saved for the Settings tab; without it the settings routes do not exist. */
  settings?: Pick<Settings, 'view' | 'save'>;
  /** The dictation engine setting and the optional engine's install actions; without it the voice routes do not exist. */
  voice?: Pick<Voice, 'view' | 'setEngine' | 'add' | 'cancel' | 'remove'>;
  claudePath?: (pid: number) => string;
  onUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  /** The audio socket of a dictation, opened by the dashboard's own page. */
  onVoiceUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  ancestors?: (pid: number) => number[];
  comm?: (pid: number) => string | undefined;
}

/** Largest accepted /hook body; a big Write payload must still get through. */
export const MAX_HOOK_BODY = 16 * 1024 * 1024;
/** An SSE client whose unsent buffer grows past this is dropped. */
const MAX_SSE_BUFFER = 1024 * 1024;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.map': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

/** Where the page opens the audio socket of a dictation. */
export const VOICE_STREAM = '/api/voice/stream';

function hostnameOf(hostHeader: string): string | undefined {
  try { return new URL(`http://${hostHeader}`).hostname; } catch { return undefined; }
}
function originHostname(origin: string): string | undefined {
  try { return new URL(origin).hostname; } catch { return undefined; }
}
function allowed(req: IncomingMessage): boolean {
  const host = hostnameOf(req.headers.host ?? '');
  if (host === undefined || !LOCAL_HOSTS.has(host)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    const oh = originHostname(origin);
    if (oh === undefined || !LOCAL_HOSTS.has(oh)) return false;
  }
  return true;
}

/** True for a request made by the dashboard's own page: its Origin is this service, under either local name. */
export function pageOrigin(req: IncomingMessage, port: number): boolean {
  const origin = req.headers.origin;
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

/** Control routes: same-origin only, custom header, JSON content type. `port` is the service's own port. */
export function controlAllowed(req: IncomingMessage, port: number): boolean {
  if (!pageOrigin(req, port)) return false;
  if (req.headers['x-0v5rvi5w'] !== '1') return false;
  const ct = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  return ct === 'application/json';
}

function isAnswer(v: any): v is Answer {
  return !!v && typeof v === 'object' && typeof v.askId === 'string' && (v.behavior === 'allow' || v.behavior === 'deny');
}

/** Events that open a dialog in the terminal: any permission request, AskUserQuestion, and dialog notifications. */
function blocking(p: HookPayload): boolean {
  return p.hook_event_name === 'PermissionRequest'
    || (p.hook_event_name === 'PreToolUse' && p.tool_name === 'AskUserQuestion')
    || (p.hook_event_name === 'Notification' && DIALOG_NOTIFICATIONS.has(p.notification_type ?? ''));
}

/**
 * Applies a hook event to the store and the event log. `ppid` enables the process-ancestry fallback:
 * only the nearest `claude` process above the hook is a candidate, so events of a nested `claude -p`
 * (unknown session) are dropped instead of landing on the session that started it.
 */
export function applyHook(
  deps: Pick<ServerDeps, 'store' | 'config' | 'ancestors' | 'comm' | 'asks' | 'restore'>, p: HookPayload, at: number, ppid?: number,
): string | undefined {
  let pid: number | undefined;
  if (ppid !== undefined) {
    const find = deps.ancestors ?? realAncestors;
    const commOf = deps.comm ?? realComm;
    pid = [ppid, ...find(ppid)].find(n => commOf(n) === 'claude');
  }
  // Resolve before the store applies the event: a SessionEnd removes the session.
  const key = deps.store.resolveKey(p.session_id, pid);
  // Every blocking event opens a dialog of its own, held or not: an earlier panel answer no longer covers it.
  if (key !== undefined && blocking(p)) deps.asks?.noteBlocking(key);
  deps.store.hook(p, at, pid);
  // Keyed on the payload, not the store: the store may have dropped the session already.
  if (p.hook_event_name === 'SessionEnd') deps.restore?.list.ended(p.session_id, p.reason);
  logEvent(join(deps.config.stateDir, 'events.jsonl'), p, at);
  if (key !== undefined) deps.asks?.onHook(key, p);
  return key;
}

function readBody(req: IncomingMessage): Promise<Buffer | 'too-large'> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_HOOK_BODY) { over = true; chunks.length = 0; } else if (!over) chunks.push(c);
    });
    req.on('end', () => resolve(over ? 'too-large' : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const MAX_RECENT = 10;
/** Working folders of the known sessions, most recently changed first, without duplicates. */
function recentFolders(views: SessionView[]): string[] {
  const out: string[] = [];
  for (const v of [...views].sort((a, b) => b.stateSince - a.stateSince)) {
    if (v.cwd && !out.includes(v.cwd)) out.push(v.cwd);
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, nosniff = false): void {
  res.writeHead(status, { 'content-type': 'application/json', ...(nosniff ? { 'x-content-type-options': 'nosniff' } : {}) });
  res.end(JSON.stringify(body));
}

/** Shared body of the prompt and interrupt routes; every refusal is a 200 with a reason. */
async function typeInto(deps: ServerDeps, key: string, what: 'prompt' | 'interrupt', body: Buffer | 'too-large'): Promise<JumpResult> {
  let b: any;
  if (body !== 'too-large') { try { b = JSON.parse(body.toString('utf8')); } catch { b = undefined; } }
  let text = '';
  if (what === 'prompt') {
    if (!b || typeof b !== 'object' || typeof b.text !== 'string') return { ok: false, reason: 'bad request' };
    text = cleanPrompt(b.text);
    if (text === '') return { ok: false, reason: 'empty prompt' };
    if (text.length > MAX_PROMPT) return { ok: false, reason: 'prompt too long' };
  }
  const viewOf = () => deps.store.views().find(v => v.key === key);
  // A prompt's Enter would land in whatever dialog is open, so prompts wait until the session is not
  // blocked at all, whatever the panel answered (a dialog can open with no hook the service could track).
  const clear = (v: SessionView | undefined) => !!v && v.state !== 'blocked' && v.asks.length === 0;
  const view = viewOf();
  if (!view) return { ok: false, reason: 'session not found' };
  if (what === 'prompt' && !clear(view)) return { ok: false, reason: 'answer the pending request first' };
  const typist = deps.control?.typistFor(key);
  if (!typist) return { ok: false, reason: 'no control route for this session' };
  // After a panel answer the session stays blocked until the tool finishes; it can be interrupted then.
  if (what === 'interrupt' && !(view.state === 'working' || (view.state === 'blocked' && !view.awaitingAnswer))) {
    return { ok: false, reason: 'session is not working' };
  }
  // Re-checked right before Enter: a dialog that opened during the paste would take Enter as "Yes".
  const stillClear = () => clear(viewOf());
  const r = what === 'prompt' ? await typist.prompt(text, stillClear) : await typist.interrupt();
  if (r.ok) deps.store.markSeen(key);
  return r;
}

async function serveStatic(deps: ServerDeps, rawPath: string, res: http.ServerResponse): Promise<void> {
  const root = deps.staticDir;
  if (!root) { res.writeHead(404).end(); return; }
  let path: string;
  try { path = decodeURIComponent(rawPath); } catch { res.writeHead(404).end(); return; }
  if (path.includes('\0') || path.split(/[\\/]/).includes('..')) { res.writeHead(404).end(); return; }
  const target = normalize(join(root, path));
  if (target !== root && !target.startsWith(root + sep)) { res.writeHead(404).end(); return; }
  for (const file of [target, join(root, 'index.html')]) {
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(data);
      return;
    } catch { /* try fallback */ }
  }
  res.writeHead(404).end();
}

/** Writes to an SSE client; a client that stops reading is destroyed once its buffer passes 1 MB. */
export function writeOrDrop(res: Pick<http.ServerResponse, 'write' | 'destroy' | 'socket'>, chunk: string): boolean {
  if (res.write(chunk) || (res.socket?.writableLength ?? 0) <= MAX_SSE_BUFFER) return true;
  res.destroy();
  return false;
}

/** Open event streams per server. */
const tabs = new WeakMap<ServerDeps, number>();

function sse(deps: ServerDeps, req: IncomingMessage, res: http.ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const send = () => { writeOrDrop(res, `event: sessions\ndata: ${JSON.stringify(deps.store.views())}\n\n`); };
  const off = deps.store.onChange(send);
  const ping = setInterval(() => writeOrDrop(res, ': ping\n\n'), 20_000);
  // close and error can both fire, on the request and on the response: the tab is counted down once.
  let open = true;
  const cleanup = () => {
    off(); clearInterval(ping);
    if (!open) return;
    open = false;
    const count = (tabs.get(deps) ?? 1) - 1;
    tabs.set(deps, count);
    deps.onTabs?.(count);
  };
  const count = (tabs.get(deps) ?? 0) + 1;
  tabs.set(deps, count);
  deps.onTabs?.(count);
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
  send();
}

async function route(deps: ServerDeps, req: IncomingMessage, res: http.ServerResponse): Promise<void> {
  const method = req.method ?? 'GET';
  const rawUrl = req.url ?? '/';
  const q = rawUrl.indexOf('?');
  const rawPath = q < 0 ? rawUrl : rawUrl.slice(0, q);
  const query = new URLSearchParams(q < 0 ? '' : rawUrl.slice(q + 1));

  if (method === 'GET' && rawPath === '/api/events') return sse(deps, req, res);

  // Scripts and the extension send no Origin; a request with one comes from a web page.
  const fromPage = req.headers.origin !== undefined;
  if (method === 'POST' && rawPath === '/hook') {
    if (fromPage) { res.writeHead(403).end(); return; }
    const body = await readBody(req);
    if (body === 'too-large') { res.writeHead(413).end(); return; }
    let p: any;
    try { p = JSON.parse(body.toString('utf8')); } catch { p = undefined; /* bad JSON: dropped */ }
    if (p && typeof p === 'object' && typeof p.session_id === 'string' && typeof p.hook_event_name === 'string') {
      const n = Number(query.get('ppid'));
      try {
        applyHook(deps, p as HookPayload, Date.now(), Number.isInteger(n) && n > 0 ? n : undefined);
      } catch (err) { console.error('hook handling failed:', err); }
    }
    res.writeHead(204).end();
    return;
  }

  if (method === 'POST' && rawPath === '/ask') {
    if (fromPage) { res.writeHead(403).end(); return; }
    const body = await readBody(req);
    if (body === 'too-large') { res.writeHead(413).end(); return; }
    let p: any;
    try { p = JSON.parse(body.toString('utf8')); } catch { p = undefined; }
    if (!(p && typeof p === 'object' && typeof p.session_id === 'string' && typeof p.hook_event_name === 'string')) {
      res.writeHead(204).end();
      return;
    }
    const n = Number(query.get('ppid'));
    let key: string | undefined;
    try {
      key = applyHook(deps, p as HookPayload, Date.now(), Number.isInteger(n) && n > 0 ? n : undefined);
    } catch (err) { console.error('hook handling failed:', err); }
    if (key === undefined || !deps.asks || !holdable(p as HookPayload)) { res.writeHead(204).end(); return; }
    const asks = deps.asks;
    const { id, done } = asks.hold(key, p as HookPayload, deps.store.entry(key)?.sessionId);
    res.on('close', () => { if (!res.writableEnded) asks.release(id); });
    const o = await done;
    if (res.destroyed || res.writableEnded) return;
    if (o.status === 200) sendJson(res, 200, o.body); else res.writeHead(204).end();
    return;
  }

  const m = /^\/api\/sessions\/([^/]+)\/(transcript|commands|seen|jump|answer|prompt|interrupt|quit|remote|resolve)$/.exec(rawPath);
  if (m) {
    let key: string;
    try { key = decodeURIComponent(m[1]); } catch { res.writeHead(404).end(); return; }
    if (m[2] === 'transcript' && method === 'GET') {
      if (!deps.store.entry(key)) { res.writeHead(404).end(); return; }
      return sendJson(res, 200, { items: deps.store.transcript(key) });
    }
    if (m[2] === 'commands' && method === 'GET') {
      const e = deps.store.entry(key);
      if (!e) { res.writeHead(404).end(); return; }
      if (!deps.commands || !e.cwd) return sendJson(res, 200, { commands: [], available: false });
      return sendJson(res, 200, await deps.commands.get((deps.claudePath ?? claudePathFor)(e.pid), e.cwd, e.configDir));
    }
    if (m[2] === 'seen' && method === 'POST') { deps.store.markSeen(key); res.writeHead(204).end(); return; }
    if (m[2] === 'answer' && method === 'POST') {
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      const body = await readBody(req);
      let a: unknown;
      if (body !== 'too-large') { try { a = JSON.parse(body.toString('utf8')); } catch { a = undefined; } }
      if (!isAnswer(a) || !deps.asks) return sendJson(res, 200, { ok: false, reason: 'bad request' });
      const r = deps.asks.answer(key, a);
      if (r.ok) deps.store.markSeen(key);
      return sendJson(res, 200, r);
    }
    if ((m[2] === 'prompt' || m[2] === 'interrupt') && method === 'POST') {
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      return sendJson(res, 200, await typeInto(deps, key, m[2], await readBody(req)));
    }
    if (m[2] === 'quit' && method === 'POST') {
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      // Answers only when the sequence is over; it runs to the end even if the page goes away first.
      // The ID is read first: the store forgets the session while it quits.
      const sessionId = deps.store.entry(key)?.sessionId;
      const r: JumpResult = deps.quitter ? await deps.quitter.quit(key) : { ok: false, reason: 'no control route for this session' };
      if (r.ok && sessionId) deps.restore?.list.remove([sessionId]);
      if (res.destroyed || res.writableEnded) return;
      return sendJson(res, 200, r);
    }
    if (m[2] === 'remote' && method === 'POST') {
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      // Like quit: answers when the sequence is over, and is not a visit, so the session is not marked seen.
      const r: JumpResult = deps.connector ? await deps.connector.connect(key) : { ok: false, reason: 'no control route for this session' };
      if (res.destroyed || res.writableEnded) return;
      return sendJson(res, 200, r);
    }
    if (m[2] === 'resolve' && method === 'POST' && deps.workspaces) {
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      const e = deps.store.entry(key);
      if (!e || !e.cwd) { res.writeHead(404).end(); return; }
      const body = await readBody(req);
      let b: any;
      if (body !== 'too-large') { try { b = JSON.parse(body.toString('utf8')); } catch { b = undefined; } }
      const c: unknown = b?.candidates;
      if (!Array.isArray(c) || c.length > MAX_CANDIDATES || !c.every(x => typeof x === 'string' && x.length <= MAX_CANDIDATE_LENGTH)) {
        res.writeHead(400).end(); return;
      }
      return sendJson(res, 200, { results: await deps.workspaces.resolve(e.cwd, c as string[]) }, true);
    }
    if (m[2] === 'jump' && method === 'POST') {
      const r: JumpResult = deps.jump ? await deps.jump(key) : { ok: false, reason: 'jump not available' };
      return sendJson(res, 200, r);
    }
  }
  if (deps.launcher && rawPath.startsWith('/api/launch')) {
    const launcher = deps.launcher;
    if (method === 'GET' && rawPath === '/api/launch/options') return sendJson(res, 200, launcher.options(recentFolders(deps.store.views())));
    if (method === 'POST' && (rawPath === '/api/launch' || rawPath === '/api/launch/browse')) {
      // These start processes: same-origin page requests only.
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      const raw = await readBody(req);
      let body: unknown;
      if (raw !== 'too-large') { try { body = JSON.parse(raw.toString('utf8')); } catch { body = undefined; } }
      if (rawPath === '/api/launch') return sendJson(res, 200, await launcher.launch(body));
      // The folder dialog stays open until the user answers it: close it if the page goes away first.
      const gone = new AbortController();
      res.on('close', () => { if (!res.writableEnded) gone.abort(); });
      const start = body && typeof body === 'object' ? (body as { start?: unknown }).start : undefined;
      const r = await launcher.browse(start, gone.signal);
      if (!res.destroyed) sendJson(res, 200, r);
      return;
    }
  }
  if (deps.health && method === 'GET' && rawPath === '/api/health') return sendJson(res, 200, await deps.health());
  if (deps.settings && rawPath === '/api/settings') {
    if (method === 'GET') {
      // Folder paths: only the dashboard's own page may read them (see the workspace routes).
      if (req.headers['x-0v5rvi5w'] !== '1') { res.writeHead(403).end(); return; }
      return sendJson(res, 200, deps.settings.view(), true);
    }
    if (method === 'POST') {
      // Writes the config file: same-origin page requests only.
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      const raw = await readBody(req);
      let body: unknown;
      if (raw !== 'too-large') { try { body = JSON.parse(raw.toString('utf8')); } catch { body = undefined; } }
      return sendJson(res, 200, deps.settings.save(body));
    }
  }
  if (deps.restore && method === 'GET' && rawPath === '/api/restore') {
    return sendJson(res, 200, deps.restore.view(deps.restore.list.entries().map(e => e.sessionId)));
  }
  if (deps.restore && method === 'POST' && rawPath === '/api/restore/forget') {
    if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
    const raw = await readBody(req);
    let body: unknown;
    if (raw !== 'too-large') { try { body = JSON.parse(raw.toString('utf8')); } catch { body = undefined; } }
    const ids = (body as { sessionIds?: unknown } | undefined)?.sessionIds;
    if (!Array.isArray(ids)) return sendJson(res, 200, { ok: false, reason: 'bad request' });
    deps.restore.list.remove(ids.filter((x): x is string => typeof x === 'string'));
    return sendJson(res, 200, { ok: true });
  }
  if (deps.voice && rawPath === '/api/voice' && method === 'GET') {
    if (req.headers['x-0v5rvi5w'] !== '1') { res.writeHead(403).end(); return; }
    return sendJson(res, 200, deps.voice.view(), true);
  }
  if (deps.voice && method === 'POST' && rawPath.startsWith('/api/voice/')) {
    const what = rawPath.slice('/api/voice/'.length);
    if (what === 'engine' || what === 'add' || what === 'cancel' || what === 'remove') {
      // These write the config file, download and delete: same-origin page requests only.
      if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
      const raw = await readBody(req);
      if (what !== 'engine') return sendJson(res, 200, await deps.voice[what]());
      let body: unknown;
      if (raw !== 'too-large') { try { body = JSON.parse(raw.toString('utf8')); } catch { body = undefined; } }
      return sendJson(res, 200, deps.voice.setEngine(body));
    }
  }
  if (deps.resume && method === 'GET' && rawPath === '/api/resume/sessions') return sendJson(res, 200, deps.resume.list());
  if (deps.resume && method === 'POST' && rawPath === '/api/resume') {
    // Starts a process: same-origin page requests only.
    if (!controlAllowed(req, req.socket.localPort ?? 0)) { res.writeHead(403).end(); return; }
    const raw = await readBody(req);
    let body: unknown;
    if (raw !== 'too-large') { try { body = JSON.parse(raw.toString('utf8')); } catch { body = undefined; } }
    return sendJson(res, 200, await deps.resume.resume(body));
  }
  if (deps.workspaces && method === 'GET' && rawPath.startsWith('/api/workspaces/')) {
    // File contents: only the dashboard's own page may read them. A page on another origin cannot send this
    // header without a preflight, which is never granted.
    if (req.headers['x-0v5rvi5w'] !== '1') { res.writeHead(403).end(); return; }
    const root = query.get('root');
    // Exactly the working folder of a running session; no prefix or sub-folder of one.
    if (!root || !deps.store.views().some(v => v.cwd === root)) { res.writeHead(404).end(); return; }
    const ws = deps.workspaces;
    const what = rawPath.slice('/api/workspaces/'.length);
    if (what === 'git') return sendJson(res, 200, await ws.git(root), true);
    if (what === 'tree') {
      const t = await ws.tree(root, query.get('dir') ?? '', query.get('all') === '1');
      if (!t) { res.writeHead(404).end(); return; }
      return sendJson(res, 200, t, true);
    }
    if (what === 'file') return sendJson(res, 200, ws.file(root, query.get('path') ?? ''), true);
    if (what === 'diff') return sendJson(res, 200, await ws.diff(root, query.get('path') ?? ''), true);
  }
  if (rawPath.startsWith('/api/')) { res.writeHead(404).end(); return; }

  if (method === 'GET' || method === 'HEAD') return serveStatic(deps, rawPath, res);
  res.writeHead(404).end();
}

export function createServer(deps: ServerDeps): http.Server {
  const server = http.createServer((req, res) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    if (!allowed(req)) { res.writeHead(403).end(); return; }
    route(deps, req, res).catch(err => {
      console.error('request failed:', err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  if (deps.onUpgrade || deps.onVoiceUpgrade) {
    server.on('upgrade', (req, socket, head) => {
      let path: string;
      try { path = new URL(req.url ?? '/', 'http://localhost').pathname; } catch { path = ''; }
      if (path === VOICE_STREAM) {
        // A page cannot add headers to a WebSocket, so the Origin the browser sets is the whole check: only the
        // dashboard's own page gets in. Scripts, the extension and other sites do not.
        if (!deps.onVoiceUpgrade || !allowed(req) || !pageOrigin(req, req.socket.localPort ?? 0)) { socket.destroy(); return; }
        deps.onVoiceUpgrade(req, socket, head);
        return;
      }
      // The extension sends no Origin; an upgrade with one comes from a web page.
      if (!deps.onUpgrade || !allowed(req) || req.headers.origin !== undefined) { socket.destroy(); return; }
      deps.onUpgrade(req, socket, head);
    });
  }
  return server;
}
