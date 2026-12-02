export const HOOK_EVENTS = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PostToolUseFailure', 'PermissionRequest', 'Notification', 'Stop', 'StopFailure'] as const;
export const MARKERS = ['0v5rvi5w/hook.sh', '0v5rvi5w/ask.sh'];

/** Whether these settings already carry a hook group of ours. */
export function hasOurHooks(settings: any): boolean {
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return false;
  return Object.values(hooks).some(groups => Array.isArray(groups) && groups.some(isOurs));
}

const isOurs = (group: any): boolean =>
  Array.isArray(group?.hooks) && group.hooks.some((h: any) => typeof h?.command === 'string' && MARKERS.some(m => h.command.includes(m)));

/** Returns a new settings object with one 0v5rvi5w group per event; existing groups of ours are replaced. */
export function addHooks(settings: any, command: string, askCommand: string): any {
  const out = structuredClone(settings ?? {});
  if (out.hooks !== undefined && (out.hooks === null || typeof out.hooks !== 'object' || Array.isArray(out.hooks))) {
    throw new Error('unexpected hooks shape: `hooks` is not an object');
  }
  const hooks = out.hooks ?? {};
  for (const ev of HOOK_EVENTS) {
    if (hooks[ev] !== undefined && !Array.isArray(hooks[ev])) throw new Error(`unexpected hooks shape: \`hooks.${ev}\` is not an array`);
    const kept = (hooks[ev] ?? []).filter((g: any) => !isOurs(g));
    // PermissionRequest blocks until the dashboard answers (or the terminal does), so it is not async and waits up to a day.
    hooks[ev] = [...kept, ev === 'PermissionRequest'
      ? { hooks: [{ type: 'command', command: askCommand, timeout: 86400 }] }
      : { hooks: [{ type: 'command', command, async: true, timeout: 5 }] }];
  }
  out.hooks = hooks;
  return out;
}

/** Returns a new settings object without our groups; drops arrays and `hooks` that end up empty. */
export function removeHooks(settings: any): any {
  const out = structuredClone(settings ?? {});
  if (!out.hooks || typeof out.hooks !== 'object') return out;
  for (const ev of Object.keys(out.hooks)) {
    if (!Array.isArray(out.hooks[ev])) continue;
    out.hooks[ev] = out.hooks[ev].filter((g: any) => !isOurs(g));
    if (out.hooks[ev].length === 0) delete out.hooks[ev];
  }
  if (Object.keys(out.hooks).length === 0) delete out.hooks;
  return out;
}
