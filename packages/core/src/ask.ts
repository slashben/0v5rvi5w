import type { HookPayload } from './types.js';
import { describeTool } from './describe.js';

/** `message`: no terminal to type into; text goes to the session as a message from another session. */
export type ControlRoute = 'tmux' | 'vscode' | 'message' | 'none';
/** Why a session has no control route, when the service knows a reason the user can act on. */
/** `use-wrapper`: the session has only the message route, and starting it through the wrapper would give the full one. */
export type ControlHint = 'tmux-missing' | 'use-wrapper';
export interface AskQuestion { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] }
export interface AskView {
  id: string; kind: 'permission' | 'question'; tool: string; summary: string;
  input: Record<string, unknown>; questions?: AskQuestion[];
  suggestions: { index: number; label: string }[]; agentId?: string; at: number;
}
export interface Answer { askId: string; behavior: 'allow' | 'deny'; suggestion?: number; message?: string; answers?: Record<string, string> }
export type Decision = { ok: true; body: object } | { ok: false; reason: string };

const MAX_TEXT = 10_000;
/** Strings in a published view's input longer than this are clipped (the held payload stays complete). */
export const MAX_VIEW_STRING = 2000;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** false for ExitPlanMode (never held); true otherwise. */
/** Notification types that announce a dialog in the terminal by themselves (not `permission_prompt`, which follows a PermissionRequest). */
export const DIALOG_NOTIFICATIONS: ReadonlySet<string> = new Set(['elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);

export function holdable(p: HookPayload): boolean {
  return p.tool_name !== 'ExitPlanMode';
}

function questionsOf(input: Record<string, unknown>): AskQuestion[] | undefined {
  if (!Array.isArray(input.questions)) return undefined;
  return input.questions.filter(
    (x): x is AskQuestion => isObj(x) && typeof x.question === 'string' && Array.isArray(x.options),
  );
}

function suggestionLabel(s: unknown): string | undefined {
  if (!isObj(s)) return undefined;
  if (s.type === 'addRules') {
    const rules = (Array.isArray(s.rules) ? s.rules : [])
      .filter((r): r is Record<string, unknown> => isObj(r) && typeof r.toolName === 'string' && r.toolName !== '');
    if (!rules.length) return undefined;
    return rules.map(r => typeof r.ruleContent === 'string' && r.ruleContent
      ? `Always allow ${r.toolName}(${r.ruleContent})` : `Always allow ${r.toolName}`).join(', ');
  }
  if (s.type === 'addDirectories') {
    const dirs = Array.isArray(s.directories) ? s.directories.filter(d => typeof d === 'string' && d !== '') : [];
    if (!dirs.length) return undefined;
    return `Always allow access to ${dirs.join(', ')}`;
  }
  return undefined;
}

function offered(p: HookPayload): { index: number; label: string }[] {
  const out: { index: number; label: string }[] = [];
  (p.permission_suggestions ?? []).forEach((s, index) => {
    const label = suggestionLabel(s);
    if (label !== undefined) out.push({ index, label });
  });
  return out;
}

function clip(v: unknown): unknown {
  if (typeof v === 'string') {
    return v.length > MAX_VIEW_STRING ? `${v.slice(0, MAX_VIEW_STRING)}… [clipped, ${v.length} chars]` : v;
  }
  if (Array.isArray(v)) return v.map(clip);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clip(x)]));
  return v;
}

export function toAskView(id: string, p: HookPayload, at: number): AskView {
  const tool = p.tool_name ?? '';
  const input = isObj(p.tool_input) ? p.tool_input : {};
  const isQuestion = tool === 'AskUserQuestion';
  const view: AskView = {
    id, kind: isQuestion ? 'question' : 'permission', tool,
    summary: describeTool(tool, input), input: clip(input) as Record<string, unknown>, suggestions: offered(p), at,
  };
  if (isQuestion) {
    const questions = questionsOf(input);
    if (questions) view.questions = questions;
  }
  if (p.agent_id) view.agentId = p.agent_id;
  return view;
}

export function buildDecision(p: HookPayload, a: Answer): Decision {
  const wrap = (decision: object): Decision =>
    ({ ok: true, body: { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } } });
  if (a.message !== undefined && a.message.length > MAX_TEXT) return { ok: false, reason: 'too long' };
  if (a.answers && Object.values(a.answers).some(v => typeof v === 'string' && v.length > MAX_TEXT)) {
    return { ok: false, reason: 'too long' };
  }
  if (a.behavior === 'deny') {
    return wrap(a.message ? { behavior: 'deny', message: a.message } : { behavior: 'deny' });
  }
  if (p.tool_name === 'AskUserQuestion') {
    const input = isObj(p.tool_input) ? p.tool_input : {};
    const given = a.answers ?? {};
    const answers: Record<string, string> = {};
    for (const q of questionsOf(input) ?? []) {
      const v = given[q.question];
      if (typeof v !== 'string' || v === '') return { ok: false, reason: 'missing answer' };
      answers[q.question] = v;
    }
    return wrap({ behavior: 'allow', updatedInput: { ...input, answers } });
  }
  if (a.suggestion !== undefined) {
    const ok = offered(p).some(s => s.index === a.suggestion);
    if (!ok) return { ok: false, reason: 'unknown suggestion' };
    return wrap({ behavior: 'allow', updatedPermissions: [p.permission_suggestions![a.suggestion]] });
  }
  return wrap({ behavior: 'allow' });
}
