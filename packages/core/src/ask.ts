import type { HookPayload } from './types.js';
import { describeTool } from './describe.js';

export type ControlRoute = 'tmux' | 'vscode' | 'none';
export interface AskQuestion { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] }
export interface AskView {
  id: string; kind: 'permission' | 'question'; tool: string; summary: string;
  input: Record<string, unknown>; questions?: AskQuestion[];
  suggestions: { index: number; label: string }[]; agentId?: string; at: number;
}
export interface Answer { askId: string; behavior: 'allow' | 'deny'; suggestion?: number; message?: string; answers?: Record<string, string> }
export type Decision = { ok: true; body: object } | { ok: false; reason: string };

const MAX_TEXT = 10_000;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** false for ExitPlanMode (never held); true otherwise. */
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
    const rules = Array.isArray(s.rules) ? s.rules.filter(isObj) : [];
    return rules.map(r => {
      const name = String(r.toolName ?? '');
      return typeof r.ruleContent === 'string' && r.ruleContent
        ? `Always allow ${name}(${r.ruleContent})` : `Always allow ${name}`;
    }).join(', ');
  }
  if (s.type === 'addDirectories') {
    const dirs = Array.isArray(s.directories) ? s.directories.filter(d => typeof d === 'string') : [];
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

export function toAskView(id: string, p: HookPayload, at: number): AskView {
  const tool = p.tool_name ?? '';
  const input = isObj(p.tool_input) ? p.tool_input : {};
  const isQuestion = tool === 'AskUserQuestion';
  const view: AskView = {
    id, kind: isQuestion ? 'question' : 'permission', tool,
    summary: describeTool(tool, input), input, suggestions: offered(p), at,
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
    const answers = a.answers ?? {};
    for (const q of questionsOf(input) ?? []) {
      const v = answers[q.question];
      if (typeof v !== 'string' || v === '') return { ok: false, reason: 'missing answer' };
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
