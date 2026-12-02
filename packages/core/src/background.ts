import type { BgTask, HookPayload, Tracked } from './types.js';

/** An agent with no sign of life for this long is taken as gone: its end was missed. */
export const BG_AGENT_STALE_MS = 30 * 60_000;
export const BG_MONITOR_GRACE_MS = 60_000;
export const BG_LABEL_MAX = 80;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

/**
 * Reads a task notification. One with a status reports the task's end; a monitor event (and a monitor's
 * expiry notice) has none.
 */
export function parseTaskNotification(text: string): { id: string; status?: string } | undefined {
  if (!text.trimStart().startsWith('<task-notification>')) return undefined;
  const id = /<task-id>([^<\s]+)<\/task-id>/.exec(text)?.[1];
  if (!id) return undefined;
  const status = /<status>([^<\s]+)<\/status>/.exec(text)?.[1];
  return status ? { id, status } : { id };
}

function labelOf(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    const line = str(c)?.split('\n').map(l => l.trim()).find(l => l.length > 0);
    if (line) return line.slice(0, BG_LABEL_MAX);
  }
  return undefined;
}

/**
 * The background task a tool call launched, read from the call's response (the input's run_in_background
 * is not reliable). Launches by subagents are not tracked: their notifications go to that subagent.
 */
export function launchOf(p: HookPayload, at: number): BgTask | undefined {
  if (p.hook_event_name !== 'PostToolUse' || p.agent_id) return undefined;
  const r = obj(p.tool_response);
  if (!r) return undefined;
  const input = p.tool_input ?? {};
  const name = p.tool_name ?? '';
  if (name === 'Bash') {
    const id = str(r.backgroundTaskId);
    return id ? { id, kind: 'command', label: labelOf(input.description, input.command) ?? name, startedAt: at } : undefined;
  }
  if (name === 'Agent') {
    const id = str(r.agentId);
    if (!id || r.isAsync !== true) return undefined;
    const agentType = str(input.subagent_type);
    const outputFile = str(r.outputFile);
    return {
      id, kind: 'agent', label: labelOf(input.description) ?? name, ...(agentType ? { agentType } : {}),
      startedAt: at, lastEventAt: at, ...(outputFile ? { outputFile } : {}),
    };
  }
  if (name === 'Monitor') {
    const id = str(r.taskId);
    if (!id) return undefined;
    const expires = r.persistent !== true && typeof r.timeoutMs === 'number';
    return {
      id, kind: 'monitor', label: labelOf(input.description, input.command) ?? name, startedAt: at,
      ...(expires ? { expiresAt: at + (r.timeoutMs as number) } : {}),
    };
  }
  return undefined;
}

/** The task a stop call ended. A stopped task sends no notification, so this call is its only end signal. */
export function stopTargetOf(p: HookPayload): string | undefined {
  if (p.hook_event_name !== 'PostToolUse' || p.agent_id || p.tool_name !== 'TaskStop') return undefined;
  return str(p.tool_input?.task_id);
}

const holds = (t: BgTask) => t.kind === 'agent';

/** The turn is over while an agent the session launched still runs: it will wake up by itself. */
export function heldByBackground(s: Tracked): boolean {
  return (s.state === 'done-unseen' || s.state === 'idle') && (s.background ?? []).some(holds);
}

export function holdLine(tasks: BgTask[]): string {
  const n = tasks.filter(holds).length;
  return `Waiting on ${n} background agent${n === 1 ? '' : 's'}`;
}

/**
 * Drops tasks whose end was missed: a silent agent (unless the session is blocked on its request, where it is
 * silent because it waits for the user) and an expired monitor. Commands and persistent monitors never time out.
 */
export function dropStale(tasks: BgTask[], at: number, blockedAgentId?: string): BgTask[] {
  const kept = tasks.filter(t => {
    if (t.kind === 'agent') return t.id === blockedAgentId || at - (t.lastEventAt ?? t.startedAt) <= BG_AGENT_STALE_MS;
    if (t.expiresAt !== undefined) return at <= t.expiresAt + BG_MONITOR_GRACE_MS;
    return true;
  });
  return kept.length === tasks.length ? tasks : kept;
}
