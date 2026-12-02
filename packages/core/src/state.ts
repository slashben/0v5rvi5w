import { describeTool } from './describe.js';
import { dropStale, launchOf, parseTaskNotification, stopTargetOf } from './background.js';
import type { BgTask, Blocked, Ev, HookPayload, State, Tracked } from './types.js';

export const RECONCILE_MS = 5000;
/** Hooks run async and can arrive out of order: a PreToolUse this soon after a permission block may predate it. */
export const BLOCK_GRACE_MS = 2000;

export type Describe = (name: string, input?: Record<string, unknown>) => string;

export function initial(at: number): Tracked {
  return { state: 'idle', stateSince: at, hooked: false };
}

const BLOCK_NOTIFICATIONS = new Set([
  'permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input',
]);

/** Move to `state` (stateSince changes only on a real change), then apply `patch`. */
function enter(s: Tracked, state: State, at: number, patch: Partial<Tracked> = {}): Tracked {
  return { ...s, ...patch, state, stateSince: state === s.state ? s.stateSince : at };
}

function working(s: Tracked, at: number, patch: Partial<Tracked> = {}): Tracked {
  return enter(s, 'working', at, { blocked: undefined, ...patch });
}

function endTurn(s: Tracked, at: number, lastMessage: string | undefined): Tracked {
  return enter(s, 'done-unseen', at, {
    lastTurnEndedAt: at, lastMessage, blocked: undefined, activity: undefined,
  });
}

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, stable(o[k])]));
  }
  return v;
}

/** Stable serialization of a tool_input (sorted keys); undefined input gives ''. */
export function inputKey(input: Record<string, unknown> | undefined): string {
  return input === undefined ? '' : JSON.stringify(stable(input));
}

/** Is this event about the very call the block is waiting on? */
const isBlockedCall = (b: Blocked, p: HookPayload) =>
  b.agentId === p.agent_id && b.tool === p.tool_name && b.inputKey === inputKey(p.tool_input);

function firstLine(text?: string): string | undefined {
  return text?.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
}

function block(s: Tracked, at: number, blocked: Blocked): Tracked {
  return enter(s, 'blocked', at, { blocked });
}

/** A late subagent tool event must not hide a session that is waiting to be read. */
const isWaitingOrIdle = (s: Tracked) => s.state === 'done-unseen' || s.state === 'idle';

function reduceHook(s: Tracked, at: number, p: HookPayload, describe: Describe): Tracked {
  const name = p.tool_name ?? '';
  const b = s.blocked;
  switch (p.hook_event_name) {
    case 'SessionStart':
      return typeof p.model === 'string' && p.model ? { ...s, model: p.model, modelAt: at } : s;
    case 'UserPromptSubmit':
      return working(s, at, { turnStartedAt: at, activity: undefined });
    case 'PreToolUse': {
      if (name === 'AskUserQuestion') {
        const qs = p.tool_input?.questions;
        const q = Array.isArray(qs) ? (qs[0] as { question?: unknown } | undefined)?.question : undefined;
        return block(s, at, {
          kind: 'question', text: typeof q === 'string' && q ? q : 'Question',
          tool: name, inputKey: inputKey(p.tool_input), agentId: p.agent_id,
        });
      }
      const activity = describe(name, p.tool_input);
      if (p.agent_id && isWaitingOrIdle(s)) return { ...s, activity };
      if (b && b.agentId !== p.agent_id) return { ...s, activity };
      if (b?.kind === 'permission' && (at - s.stateSince < BLOCK_GRACE_MS || isBlockedCall(b, p))) {
        return { ...s, activity };
      }
      return working(s, at, { activity });
    }
    case 'PostToolUse':
    case 'PostToolUseFailure':
      if (p.agent_id && isWaitingOrIdle(s)) return s;
      if (b && !isBlockedCall(b, p)) return s;
      return working(s, at);
    case 'PermissionRequest':
      if (name === 'AskUserQuestion' && b?.kind === 'question') return s;
      return block(s, at, {
        kind: 'permission', tool: p.tool_name, text: describe(name, p.tool_input),
        inputKey: inputKey(p.tool_input), agentId: p.agent_id,
      });
    case 'SubagentStop':
      return b && p.agent_id && b.agentId === p.agent_id ? working(s, at) : s;
    case 'Notification':
      if (p.notification_type && BLOCK_NOTIFICATIONS.has(p.notification_type) && !b) {
        return block(s, at, { kind: 'question', text: p.message ?? 'Waiting for input' });
      }
      return s;
    case 'Stop':
      return endTurn(s, at, firstLine(p.last_assistant_message));
    case 'StopFailure':
      return endTurn(s, at, 'Stopped: API error');
    default:
      return s;
  }
}

/** Replaces the task list; an empty one is stored as absent. Returns `s` itself when the list is unchanged. */
function withTasks(s: Tracked, tasks: BgTask[]): Tracked {
  if (tasks === (s.background ?? NONE)) return s;
  return { ...s, background: tasks.length ? tasks : undefined };
}
const NONE: BgTask[] = [];

function without(tasks: BgTask[], ids: string[]): BgTask[] {
  const kept = tasks.filter(t => !ids.includes(t.id));
  return kept.length === tasks.length ? tasks : kept;
}

/** Background task bookkeeping for a hook event; the session's state is decided separately. */
function trackTasks(s: Tracked, at: number, p: HookPayload, describe: Describe): Tracked {
  const tasks = s.background ?? NONE;
  const launched = launchOf(p, at);
  if (launched) return tasks.some(t => t.id === launched.id) ? s : withTasks(s, [...tasks, launched]);
  if (!tasks.length) return s;
  const stopped = stopTargetOf(p);
  if (stopped) return withTasks(s, without(tasks, [stopped]));
  switch (p.hook_event_name) {
    case 'UserPromptSubmit': {
      const note = parseTaskNotification(p.prompt ?? '');
      return note?.status ? withTasks(s, without(tasks, [note.id])) : s;
    }
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      if (!p.agent_id || !tasks.some(t => t.id === p.agent_id)) return s;
      const activity = p.hook_event_name === 'PreToolUse' ? describe(p.tool_name ?? '', p.tool_input) : undefined;
      return withTasks(s, tasks.map(t => t.id !== p.agent_id ? t
        : { ...t, lastEventAt: at, ...(activity ? { activity } : {}) }));
    }
    default:
      return s;
  }
}

function reduceRegistry(s: Tracked, e: Extract<Ev, { t: 'registry' }>): Tracked {
  const next: Tracked = { ...s, registry: { status: e.status, since: e.since, waitingFor: e.waitingFor } };
  if (s.hooked) return reconcile(next, e.at);
  switch (e.status) {
    case 'busy':
    case 'shell':
      return s.state === 'working'
        ? next
        : working(next, e.at, { turnStartedAt: e.since });
    case 'waiting':
    case 'blocked':
      return block(next, e.at, { kind: 'question', text: e.waitingFor ?? 'Waiting for input' });
    case 'idle': {
      const lastTurnEndedAt = s.state === 'working' || s.state === 'blocked' ? e.since : s.lastTurnEndedAt;
      const unseen = lastTurnEndedAt !== undefined && lastTurnEndedAt > (s.seenAt ?? -1);
      return enter(next, unseen ? 'done-unseen' : 'idle', e.at, { lastTurnEndedAt, blocked: undefined, activity: undefined });
    }
    default:
      return next;
  }
}

/** For hooked sessions the registry only corrects missed hooks (e.g. an Esc interrupt). */
function reconcile(s: Tracked, at: number): Tracked {
  const r = s.registry;
  if (!r) return s;
  if (r.status === 'idle' && (s.state === 'working' || s.state === 'blocked')
      && at - Math.max(r.since, s.stateSince) > RECONCILE_MS) {
    return enter(s, 'done-unseen', at, { lastTurnEndedAt: r.since, blocked: undefined, activity: undefined });
  }
  if ((r.status === 'busy' || r.status === 'shell') && r.since > s.stateSince
      && (s.state === 'idle' || s.state === 'done-unseen')) {
    return working(s, at, { turnStartedAt: r.since });
  }
  if ((r.status === 'waiting' || r.status === 'blocked') && r.since > s.stateSince && s.state !== 'blocked') {
    return block(s, at, { kind: 'question', text: r.waitingFor ?? 'Waiting for input' });
  }
  return s;
}

export function reduce(s: Tracked, e: Ev, describe: Describe = describeTool): Tracked {
  switch (e.t) {
    case 'hook':
      return reduceHook(trackTasks({ ...s, hooked: true }, e.at, e.p, describe), e.at, e.p, describe);
    case 'registry':
      return reduceRegistry(s, e);
    case 'seen': {
      const seen = { ...s, seenAt: e.at };
      return s.state === 'done-unseen' ? enter(seen, 'idle', e.at) : seen;
    }
    case 'model':
      // An older transcript entry must not replace what a later hook reported.
      return s.modelAt !== undefined && e.at < s.modelAt ? s : { ...s, model: e.model, modelAt: e.at };
    case 'bg-ended':
      return s.background ? withTasks(s, without(s.background, e.ids)) : s;
    case 'bg-alive':
      return s.background?.some(t => e.ids.includes(t.id))
        ? withTasks(s, s.background.map(t => e.ids.includes(t.id) ? { ...t, lastEventAt: e.at } : t)) : s;
    case 'tick': {
      const live = s.background
        ? withTasks(s, dropStale(s.background, e.at, s.state === 'blocked' ? s.blocked?.agentId : undefined)) : s;
      return live.hooked ? reconcile(live, e.at) : live;
    }
  }
}
