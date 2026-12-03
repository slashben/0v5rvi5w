import { readdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import type { JumpResult } from './http.js';
import { sameStart, type RegistryEntry } from './registry.js';

/**
 * Messages to a session over the local socket Claude Code sessions use to message each other. Undocumented:
 * read from Claude Code 2.1.335. The session's Claude sees the text as a message from another session, not as
 * a prompt its user typed; slash commands are not run, and nothing is written back on the connection.
 */
export const PEER_PROTOCOL = 1;
export const PEER_FROM = '0v5rvi5w';
/** Connect and write. */
export const PEER_TIMEOUT_MS = 2000;
/** A session closes a connection it does not accept; this is how long a send waits to see that. */
export const PEER_SETTLE_MS = 300;
export const NO_KEY = 'the session has no message key';
export const UNREACHABLE = 'the session could not be reached';
export const REFUSED = 'the session refused the message';

/** True when the entry can take a message: protocol 1, a socket path and a key file. */
export function canMessage(e: RegistryEntry): boolean {
  return e.peerProtocol === PEER_PROTOCOL && e.messagingSocketPath !== undefined && e.hasPeerKey;
}

/** The token and start time from the session's key file (`<pid>.<hash>.key`); the token goes nowhere but the socket. */
function readKey(e: RegistryEntry): { token: string; procStart?: string } | undefined {
  try {
    const sdir = join(e.configDir, 'sessions');
    const name = readdirSync(sdir).find(f => f.startsWith(`${e.pid}.`) && f.endsWith('.key'));
    if (!name) return undefined;
    const j = JSON.parse(readFileSync(join(sdir, name), 'utf8'));
    if (!j || typeof j.peerToken !== 'string' || j.peerToken === '') return undefined;
    return { token: j.peerToken, procStart: j.procStart === undefined ? undefined : String(j.procStart) };
  } catch { return undefined; }
}

/** Sends one message. Every failure is a reason; the token is in none of them. */
export function sendPeerMessage(
  e: RegistryEntry, text: string, opts: { timeoutMs?: number; settleMs?: number } = {},
): Promise<JumpResult> {
  const path = e.messagingSocketPath;
  if (path === undefined) return Promise.resolve({ ok: false, reason: UNREACHABLE });
  const key = readKey(e);
  if (!key) return Promise.resolve({ ok: false, reason: NO_KEY });
  // A key left by an earlier process with the same pid is not this session's.
  if (e.procStart !== undefined && key.procStart !== undefined && !sameStart(e.procStart, key.procStart)) {
    return Promise.resolve({ ok: false, reason: UNREACHABLE });
  }
  const frames = JSON.stringify({ type: 'auth', token: key.token }) + '\n'
    + JSON.stringify({ type: 'user', message: { content: text }, from: PEER_FROM, session_id: e.sessionId }) + '\n';

  return new Promise<JumpResult>(resolve => {
    let connected = false, done = false, settle: NodeJS.Timeout | undefined;
    const s = net.connect(path);
    const finish = (r: JumpResult) => {
      if (done) return;
      done = true;
      clearTimeout(box); clearTimeout(settle);
      s.destroy();
      resolve(r);
    };
    const box = setTimeout(() => finish({ ok: false, reason: UNREACHABLE }), opts.timeoutMs ?? PEER_TIMEOUT_MS);
    // Before the connection there is no session to refuse; after it, a close or an error is the session's doing.
    const lost = () => finish({ ok: false, reason: connected ? REFUSED : UNREACHABLE });
    s.on('error', lost);
    s.on('close', lost);
    s.on('data', () => {});
    s.on('connect', () => {
      connected = true;
      s.write(frames, err => {
        if (err) { lost(); return; }
        clearTimeout(box);
        settle = setTimeout(() => finish({ ok: true }), opts.settleMs ?? PEER_SETTLE_MS);
      });
    });
  });
}
