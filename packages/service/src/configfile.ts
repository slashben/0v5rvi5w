import { readFileSync, realpathSync, statSync } from 'node:fs';
import { configFile } from './config.js';
import { writeAtomic } from './install/servicemanager.js';

/**
 * Changes the config file in place: `patch` gets the file's entries (none when there is no file) and edits them.
 * The file is written whole or not at all, where it really is when it sits behind a link, with its mode and the
 * entries the service does not know kept. A file that cannot be understood is refused and left as it is.
 */
export function patchConfigFile(
  env: NodeJS.ProcessEnv, home: string, patch: (raw: Record<string, unknown>) => void,
): { ok: true } | { ok: false; reason: string } {
  let file = configFile(env, home);
  let mode: number | undefined;
  try { file = realpathSync(file); mode = statSync(file).mode & 0o777; } catch { /* no file yet */ }
  let raw: Record<string, unknown> = {};
  let text: string | undefined;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, reason: `config.json could not be read (${(err as Error).message})` };
  }
  if (text !== undefined) {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { parsed = undefined; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'config.json is not a JSON object; repair it by hand' };
    }
    raw = parsed as Record<string, unknown>;
  }
  patch(raw);
  try { writeAtomic(file, JSON.stringify(raw, null, 2) + '\n', mode); } catch (err) {
    return { ok: false, reason: `config.json could not be written (${(err as Error).message})` };
  }
  return { ok: true };
}
