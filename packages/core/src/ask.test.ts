import { describe, it, expect } from 'vitest';
import { toAskView, buildDecision, holdable } from './ask.js';

const perm = { session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash',
  tool_input: { command: 'npm run migrate' },
  permission_suggestions: [
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run migrate' }], behavior: 'allow', destination: 'localSettings' },
  ] };
const q = { session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which fruit?', header: 'Fruit', multiSelect: false,
    options: [{ label: 'Apple' }, { label: 'Banana' }] }] } };

describe('ask', () => {
  it('offers only rule and directory suggestions, keeping original indexes', () => {
    expect(toAskView('a1', perm, 5).suggestions).toEqual([{ index: 1, label: 'Always allow Bash(npm run migrate)' }]);
  });
  it('labels rules without content and directories', () => {
    const p = { ...perm, permission_suggestions: [
      { type: 'addRules', rules: [{ toolName: 'Read' }, { toolName: 'Bash', ruleContent: 'ls' }] },
      { type: 'addDirectories', directories: ['/tmp/x'] },
    ] };
    expect(toAskView('a1', p, 5).suggestions).toEqual([
      { index: 0, label: 'Always allow Read, Always allow Bash(ls)' },
      { index: 1, label: 'Always allow access to /tmp/x' },
    ]);
  });
  it('builds allow', () => {
    expect(buildDecision(perm, { askId: 'a1', behavior: 'allow' })).toEqual({ ok: true, body:
      { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } } });
  });
  it('builds always-allow with the chosen suggestion', () => {
    const d = buildDecision(perm, { askId: 'a1', behavior: 'allow', suggestion: 1 });
    expect((d as any).body.hookSpecificOutput.decision.updatedPermissions).toEqual([perm.permission_suggestions[1]]);
  });
  it('refuses a setMode suggestion', () => {
    expect(buildDecision(perm, { askId: 'a1', behavior: 'allow', suggestion: 0 })).toEqual({ ok: false, reason: 'unknown suggestion' });
  });
  it('builds deny with message', () => {
    expect((buildDecision(perm, { askId: 'a1', behavior: 'deny', message: 'not now' }) as any).body.hookSpecificOutput.decision)
      .toEqual({ behavior: 'deny', message: 'not now' });
  });
  it('builds a question answer', () => {
    expect((buildDecision(q, { askId: 'a1', behavior: 'allow', answers: { 'Which fruit?': 'Banana' } }) as any).body.hookSpecificOutput.decision)
      .toEqual({ behavior: 'allow', updatedInput: { questions: q.tool_input.questions, answers: { 'Which fruit?': 'Banana' } } });
  });
  it('requires an answer per question', () => {
    expect(buildDecision(q, { askId: 'a1', behavior: 'allow', answers: {} })).toEqual({ ok: false, reason: 'missing answer' });
  });
  it('rejects overlong message or answer', () => {
    const long = 'x'.repeat(10001);
    expect(buildDecision(perm, { askId: 'a1', behavior: 'deny', message: long })).toEqual({ ok: false, reason: 'too long' });
    expect(buildDecision(q, { askId: 'a1', behavior: 'allow', answers: { 'Which fruit?': long } })).toEqual({ ok: false, reason: 'too long' });
  });
  it('does not hold plan approval', () => {
    expect(holdable({ ...perm, tool_name: 'ExitPlanMode' })).toBe(false);
    expect(holdable(perm)).toBe(true);
  });
  it('marks questions and drops malformed ones', () => {
    expect(toAskView('a1', q, 5).kind).toBe('question');
    expect(toAskView('a1', { ...q, tool_input: { questions: [{ nope: 1 }] } }, 5).questions).toEqual([]);
  });
});
