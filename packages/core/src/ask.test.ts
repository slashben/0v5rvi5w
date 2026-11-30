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
  it('F3: clips long strings in the view input, recursively, but not questions or the held payload', () => {
    const big = 'x'.repeat(5000);
    const p = { ...perm, tool_name: 'Write', tool_input: { file_path: '/a', content: big, nested: { list: ['ok', big], n: 3 } } };
    const v = toAskView('a1', p, 5);
    const clipped = 'x'.repeat(2000) + '… [clipped, 5000 chars]';
    expect(v.input).toEqual({ file_path: '/a', content: clipped, nested: { list: ['ok', clipped], n: 3 } });
    expect(p.tool_input.content).toBe(big);
    expect('y'.repeat(2000)).toBe(toAskView('a1', { ...perm, tool_input: { command: 'y'.repeat(2000) } }, 5).input.command);
    const longQ = { ...q, tool_input: { questions: [{ question: big, options: [{ label: 'A' }] }] } };
    const qv = toAskView('a1', longQ, 5);
    expect(qv.questions![0].question).toBe(big);
    expect((qv.input as any).questions[0].question).toBe('x'.repeat(2000) + '… [clipped, 5000 chars]');
    const d = buildDecision(longQ, { askId: 'a1', behavior: 'allow', answers: { [big]: 'A' } }) as any;
    expect(d.body.hookSpecificOutput.decision.updatedInput.questions).toEqual(longQ.tool_input.questions);
  });
  it('M4: drops rule and directory suggestions without valid entries', () => {
    const p = { ...perm, permission_suggestions: [
      { type: 'addRules', rules: [] },
      { type: 'addRules', rules: [{ ruleContent: 'ls' }, 5, { toolName: '' }] },
      { type: 'addDirectories', directories: [] },
      { type: 'addDirectories', directories: [3, ''] },
      { type: 'addRules', rules: [{ toolName: 'Read' }, { nope: 1 }] },
    ] };
    expect(toAskView('a1', p, 5).suggestions).toEqual([{ index: 4, label: 'Always allow Read' }]);
    expect(buildDecision(p, { askId: 'a1', behavior: 'allow', suggestion: 0 })).toEqual({ ok: false, reason: 'unknown suggestion' });
  });
  it('M4: passes only answers to asked questions with non-empty string values', () => {
    const d = buildDecision(q, { askId: 'a1', behavior: 'allow',
      answers: { 'Which fruit?': 'Apple', 'Injected?': 'yes', '': 'x' } as Record<string, string> }) as any;
    expect(d.body.hookSpecificOutput.decision.updatedInput.answers).toEqual({ 'Which fruit?': 'Apple' });
    const two = { ...q, tool_input: { questions: [...q.tool_input.questions, { question: 'Size?', options: [{ label: 'S' }] }] } };
    expect(buildDecision(two, { askId: 'a1', behavior: 'allow', answers: { 'Which fruit?': 'Apple', 'Size?': '' } }))
      .toEqual({ ok: false, reason: 'missing answer' });
    const d2 = buildDecision(q, { askId: 'a1', behavior: 'allow', answers: { 'Which fruit?': 'Apple', x: 5 as any } }) as any;
    expect(d2.body.hookSpecificOutput.decision.updatedInput.answers).toEqual({ 'Which fruit?': 'Apple' });
  });
});
