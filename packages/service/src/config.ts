import { readFileSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';

export type VoiceEngine = 'browser' | 'nemotron';

export interface Config {
  configDirs: string[]; port: number; stateDir: string;
  /** Where things the service downloads are kept (the optional voice engine). */
  dataDir: string;
  /** The dictation engine chosen on the Settings tab. */
  voiceEngine: VoiceEngine;
  /** The folder the "New session" form starts with. */
  defaultWorkspace?: string;
}

export const expand = (p: string, home: string) =>
  p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p;

/** Where the optional config file is. */
export function configFile(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), '0v5rvi5w', 'config.json');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): Config {
  let file: { port?: unknown; configDirs?: unknown; defaultWorkspace?: unknown; voiceEngine?: unknown } = {};
  try {
    const raw = JSON.parse(readFileSync(configFile(env, home), 'utf8'));
    if (raw && typeof raw === 'object') file = raw;
  } catch { /* missing or corrupt: use defaults */ }

  const dirs = Array.isArray(file.configDirs) && file.configDirs.every(d => typeof d === 'string')
    ? (file.configDirs as string[])
    : ['~/.claude', '~/.claude-personal'];
  const port = typeof file.port === 'number' && Number.isInteger(file.port) && file.port >= 1 && file.port <= 65535 ? file.port : 4777;
  return {
    configDirs: dirs.map(d => expand(d, home)),
    port,
    stateDir: join(env.XDG_STATE_HOME || join(home, '.local', 'state'), '0v5rvi5w'),
    dataDir: join(env.XDG_DATA_HOME || join(home, '.local', 'share'), '0v5rvi5w'),
    voiceEngine: file.voiceEngine === 'nemotron' ? 'nemotron' : 'browser',
    ...(typeof file.defaultWorkspace === 'string' && file.defaultWorkspace
      ? { defaultWorkspace: expand(file.defaultWorkspace, home) } : {}),
  };
}
