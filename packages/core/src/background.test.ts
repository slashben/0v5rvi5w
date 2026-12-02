import { expect, test } from 'vitest';
import {
  BG_AGENT_STALE_MS, BG_LABEL_MAX, BG_MONITOR_GRACE_MS, dropStale, heldByBackground, holdLine, launchOf,
  parseTaskNotification, stopTargetOf,
} from './background.js';
import { initial } from './state.js';
import type { BgTask, HookPayload, State } from './types.js';

const note = (id: string, status?: string) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n` +
  (status ? `<status>${status}</status>\n` : '<event>review-landed</event>\n') + '<summary>x</summary>\n</task-notification>';
const post = (tool: string, input: Record<string, unknown>, resp: unknown, extra = {}): HookPayload =>
  ({ session_id: 's', hook_event_name: 'PostToolUse', tool_name: tool, tool_input: input, tool_response: resp, ...extra });

test('parseTaskNotification: id and status', () => {
  expect(parseTaskNotification(note('b1', 'completed'))).toEqual({ id: 'b1', status: 'completed' });
  expect(parseTaskNotification(note('b1', 'failed'))).toEqual({ id: 'b1', status: 'failed' });
});
test('parseTaskNotification: a monitor event has no status', () => {
  expect(parseTaskNotification(note('m1'))).toEqual({ id: 'm1' });
});
test('parseTaskNotification: other text', () => {
  expect(parseTaskNotification('hello')).toBeUndefined();
  expect(parseTaskNotification('<agent-message from="a1">hi</agent-message>')).toBeUndefined();
  expect(parseTaskNotification('please explain <task-id>x</task-id>')).toBeUndefined(); // no wrapper at the start
});
test('launchOf: background command', () => {
  expect(launchOf(post('Bash', { command: 'npm run dev', description: 'Dev server' }, { stdout: '', backgroundTaskId: 'b7' }), 5))
    .toEqual({ id: 'b7', kind: 'command', label: 'Dev server', startedAt: 5 });
  expect(launchOf(post('Bash', { command: 'npm run dev' }, { backgroundTaskId: 'b7' }), 5)?.label).toBe('npm run dev');
});
test('launchOf: background agent', () => {
  expect(launchOf(post('Agent', { description: 'Review branch', subagent_type: 'general-purpose' },
    { isAsync: true, status: 'async_launched', agentId: 'a76', outputFile: '/t/a76.output' }), 5))
    .toEqual({ id: 'a76', kind: 'agent', label: 'Review branch', agentType: 'general-purpose', startedAt: 5, lastEventAt: 5, outputFile: '/t/a76.output' });
});
test('launchOf: monitor with and without a timeout', () => {
  expect(launchOf(post('Monitor', { description: 'CI checks' }, { taskId: 'm1', timeoutMs: 600000, persistent: false }), 5))
    .toEqual({ id: 'm1', kind: 'monitor', label: 'CI checks', startedAt: 5, expiresAt: 600005 });
  expect(launchOf(post('Monitor', { description: 'Logs' }, { taskId: 'm2', persistent: true, timeoutMs: 600000 }), 5)?.expiresAt).toBeUndefined();
});
test('launchOf: not a launch', () => {
  expect(launchOf(post('Bash', { command: 'ls' }, { stdout: 'a' }), 5)).toBeUndefined();              // foreground
  expect(launchOf(post('Agent', { description: 'x' }, { status: 'completed', agentId: 'a1' }), 5)).toBeUndefined(); // foreground agent
  expect(launchOf(post('Bash', {}, { backgroundTaskId: 'b7' }, { agent_id: 'a1' }), 5)).toBeUndefined(); // launched by a subagent
  expect(launchOf({ ...post('Bash', {}, { backgroundTaskId: 'b7' }), hook_event_name: 'PreToolUse' }, 5)).toBeUndefined();
});
test('review focus 5: odd responses give no task; long labels are cut', () => {
  for (const r of ['text', null, [], 7, { backgroundTaskId: 3 }, { isAsync: true }]) {
    expect(launchOf(post('Bash', { command: 'x' }, r), 5)).toBeUndefined();
    expect(launchOf(post('Agent', { description: 'x' }, r), 5)).toBeUndefined();
  }
  const t = launchOf(post('Bash', { command: 'a'.repeat(500) + '\nsecond' }, { backgroundTaskId: 'b' }), 5)!;
  expect(t.label).toHaveLength(BG_LABEL_MAX);
  expect(launchOf(post('Bash', { command: '\n  first\nsecond' }, { backgroundTaskId: 'b' }), 5)!.label).toBe('first');
});
test('stopTargetOf: the stop call names its task', () => {
  const stop = post('TaskStop', { task_id: 'bcy0270h4' }, { message: 'Successfully stopped task: bcy0270h4 (sleep 300)', task_id: 'bcy0270h4' });
  expect(stopTargetOf(stop)).toBe('bcy0270h4');
  expect(stopTargetOf({ ...stop, agent_id: 'a1' })).toBeUndefined();
  expect(stopTargetOf({ ...stop, hook_event_name: 'PreToolUse' })).toBeUndefined();
  expect(stopTargetOf(post('Bash', { task_id: 'x' }, {}))).toBeUndefined();
  expect(stopTargetOf(post('TaskStop', {}, {}))).toBeUndefined();
});
test('heldByBackground: turn over and an agent runs', () => {
  const agent: BgTask = { id: 'a', kind: 'agent', label: 'x', startedAt: 0 };
  const cmd: BgTask = { id: 'b', kind: 'command', label: 'x', startedAt: 0 };
  const s = (state: State, background: BgTask[]) => ({ ...initial(0), state, background });
  expect(heldByBackground(s('done-unseen', [agent]))).toBe(true);
  expect(heldByBackground(s('idle', [cmd, agent]))).toBe(true);
  expect(heldByBackground(s('idle', [cmd]))).toBe(false);
  expect(heldByBackground(s('working', [agent]))).toBe(false);
  expect(heldByBackground(s('blocked', [agent]))).toBe(false);
  expect(heldByBackground(initial(0))).toBe(false);
});
test('holdLine counts agents only', () => {
  const a = (id: string): BgTask => ({ id, kind: 'agent', label: 'x', startedAt: 0 });
  expect(holdLine([a('1'), { id: 'c', kind: 'command', label: 'x', startedAt: 0 }])).toBe('Waiting on 1 background agent');
  expect(holdLine([a('1'), a('2')])).toBe('Waiting on 2 background agents');
});
test('dropStale', () => {
  const agent = (lastEventAt?: number): BgTask => ({ id: 'a', kind: 'agent', label: 'x', startedAt: 1000, lastEventAt });
  expect(dropStale([agent(1000)], 1000 + BG_AGENT_STALE_MS)).toHaveLength(1);
  expect(dropStale([agent(1000)], 1001 + BG_AGENT_STALE_MS)).toHaveLength(0);
  expect(dropStale([agent()], 1001 + BG_AGENT_STALE_MS)).toHaveLength(0);            // falls back to startedAt
  expect(dropStale([agent(1000)], 1001 + BG_AGENT_STALE_MS, 'a')).toHaveLength(1);   // blocked on this agent
  expect(dropStale([agent(1000)], 1001 + BG_AGENT_STALE_MS, 'other')).toHaveLength(0);
  const mon: BgTask = { id: 'm', kind: 'monitor', label: 'x', startedAt: 0, expiresAt: 5000 };
  expect(dropStale([mon], 5000 + BG_MONITOR_GRACE_MS)).toHaveLength(1);
  expect(dropStale([mon], 5001 + BG_MONITOR_GRACE_MS)).toHaveLength(0);
  const forever: BgTask[] = [{ id: 'c', kind: 'command', label: 'x', startedAt: 0 }, { id: 'p', kind: 'monitor', label: 'x', startedAt: 0 }];
  expect(dropStale(forever, 1e12)).toBe(forever);                                     // same array when nothing drops
});
