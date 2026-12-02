import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config.js';

/** What `install` reads and where it writes. Shared with the dependency checks, which only read. */
export type Exec = (cmd: string, args: string[]) => Promise<{ stdout: string }>;
export const WINDOW_CALLS = 'window-calls@domandoman.xyz';
/** The launchd agent's name on macOS. */
export const LAUNCHD_LABEL = 'io.github.slashben.0v5rvi5w';

export type SettingsPlan = { dir: string; file: string; settings: any; exists: boolean; mode: number } | { dir: string; skip: string };

/** Reads every configured dir's settings without writing anything. */
export function planSettings(config: Config): SettingsPlan[] {
  const plans: SettingsPlan[] = [];
  for (const dir of config.configDirs) {
    const file = join(dir, 'settings.json');
    if (existsSync(file)) {
      try {
        const settings = JSON.parse(readFileSync(file, 'utf8'));
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('not a JSON object');
        plans.push({ dir, file, settings, exists: true, mode: statSync(file).mode & 0o777 });
      } catch (err) {
        plans.push({ dir, skip: `${file} is not valid JSON (${(err as Error).message})` });
      }
    } else if (existsSync(dir)) {
      plans.push({ dir, file, settings: {}, exists: false, mode: 0o600 });
    }
  }
  return plans;
}

export const paths = (home: string) => ({
  hook: join(home, '.local/share/0v5rvi5w/hook.sh'),
  ask: join(home, '.local/share/0v5rvi5w/ask.sh'),
  unit: join(home, '.config/systemd/user/0v5rvi5w.service'),
  plist: join(home, 'Library/LaunchAgents', `${LAUNCHD_LABEL}.plist`),
  log: join(home, 'Library/Logs/0v5rvi5w.log'),
});

