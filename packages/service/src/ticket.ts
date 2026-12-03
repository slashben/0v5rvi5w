import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/** What a new terminal window is to run: `claude` with `args` in `cwd`. `configDir: null` unsets CLAUDE_CONFIG_DIR. */
export interface SessionSpec { cwd: string; configDir: string | null; args: string[] }

/** A ticket nobody collected within this time is deleted. */
export const TICKET_MAX_AGE_MS = 60_000;
const ID = /^[0-9a-f]{32}$/;
const FILE = /^[0-9a-f]{32}\.json$/;

/**
 * Where tickets live. Fixed from the home folder, not from XDG_STATE_HOME: the service and the shell in the
 * new window can have different environments and must agree.
 */
export function ticketDir(home: string): string {
  return join(home, '.local', 'state', '0v5rvi5w', 'launch');
}

const fileOf = (dir: string, id: string): string | undefined => (ID.test(id) ? join(dir, `${id}.json`) : undefined);

/**
 * Stores what a launch is to run, to be collected once by `0v5rvi5w open-session <id>` in the new window.
 * This is how request values reach the session without ever being part of a command line.
 */
export function writeTicket(dir: string, spec: SessionSpec): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const id = randomBytes(16).toString('hex');
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(spec), { mode: 0o600, flag: 'wx' });
  return id;
}

export function ticketExists(dir: string, id: string): boolean {
  const file = fileOf(dir, id);
  return file !== undefined && existsSync(file);
}

/** Deletes a ticket. False when there was none to delete: it was collected, or never existed. */
export function dropTicket(dir: string, id: string): boolean {
  const file = fileOf(dir, id);
  if (!file) return false;
  try { unlinkSync(file); return true; } catch { return false; }
}

const clean = (s: unknown): s is string => typeof s === 'string' && !s.includes('\0');

function parse(text: string): SessionSpec | undefined {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return undefined; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const { cwd, configDir, args } = v as Record<string, unknown>;
  if (!clean(cwd) || !isAbsolute(cwd)) return undefined;
  if (configDir !== null && !clean(configDir)) return undefined;
  if (!Array.isArray(args) || !args.every(clean)) return undefined;
  return { cwd, configDir, args };
}

/** Reads and deletes a ticket. Undefined when there is none, the id is malformed, or the content is not a spec. */
export function takeTicket(dir: string, id: string): SessionSpec | undefined {
  const file = fileOf(dir, id);
  if (!file) return undefined;
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return undefined; }
  // Deleted before use: a ticket starts at most one session.
  try { unlinkSync(file); } catch { return undefined; }
  return parse(text);
}

/** Deletes tickets nobody collected. */
export function sweepTickets(dir: string, now: number, maxAgeMs: number = TICKET_MAX_AGE_MS): void {
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!FILE.test(name)) continue;
    const file = join(dir, name);
    try { if (now - statSync(file).mtimeMs > maxAgeMs) unlinkSync(file); } catch { /* gone meanwhile */ }
  }
}
