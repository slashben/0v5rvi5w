import { expect, test } from 'vitest';
import { BLOCK_GRACE_MS, initial, inputKey, reduce, RECONCILE_MS } from './state.js';
import type { Ev, HookPayload, Tracked } from './types.js';
import { BG_AGENT_STALE_MS, heldByBackground } from './background.js';

const hook = (name: string, at: number, extra: Partial<HookPayload> = {}): Ev =>
  ({ t: 'hook', at, p: { session_id: 's', hook_event_name: name, ...extra } });
const run = (...evs: Ev[]) => evs.reduce((s, e) => reduce(s, e), initial(0));

test('normal turn', () => {
  const s = run(hook('UserPromptSubmit', 10), hook('PreToolUse', 20, {tool_name:'Bash'}),
                hook('PostToolUse', 30, {tool_name:'Bash'}), hook('Stop', 40, {last_assistant_message:'\nAll done.\nMore'}));
  expect(s).toMatchObject({state:'done-unseen', stateSince:40, lastTurnEndedAt:40, lastMessage:'All done.', hooked:true});
});
test('permission asked then granted', () => {
  const x = {tool_name:'Bash', tool_input:{command:'x'}};
  const asked = run(hook('UserPromptSubmit',10), hook('PreToolUse',20,x), hook('PermissionRequest',21,x));
  expect(asked.state).toBe('blocked'); expect(asked.blocked).toMatchObject({kind:'permission', tool:'Bash', inputKey:inputKey({command:'x'})});
  expect(reduce(asked, hook('PostToolUse',50,x)).state).toBe('working');
});
test('permission denied: next tool call in same scope clears the block', () => {
  const asked = run(hook('PermissionRequest',21,{tool_name:'Bash'}));
  expect(reduce(asked, hook('PreToolUse',21 + BLOCK_GRACE_MS,{tool_name:'Read'})).state).toBe('working');
});
test('review focus 1: other tool finishing does not clear a block', () => {
  const asked = run(hook('PermissionRequest',21,{tool_name:'Bash'}));
  expect(reduce(asked, hook('PostToolUse',25,{tool_name:'Read'})).state).toBe('blocked');
});
test('review focus 1: subagent events do not clear a main-agent block', () => {
  const asked = run(hook('PermissionRequest',21,{tool_name:'Bash'}));
  expect(reduce(asked, hook('PreToolUse',25,{tool_name:'Grep', agent_id:'a1'})).state).toBe('blocked');
  expect(reduce(asked, hook('PostToolUse',26,{tool_name:'Bash', agent_id:'a1'})).state).toBe('blocked');
});
test('AskUserQuestion blocks with the question text', () => {
  const s = run(hook('PreToolUse',5,{tool_name:'AskUserQuestion', tool_input:{questions:[{question:'Which DB?'}]}}));
  expect(s.blocked).toEqual({kind:'question', text:'Which DB?', tool:'AskUserQuestion',
    inputKey:inputKey({questions:[{question:'Which DB?'}]})});
});
test('notification permission_prompt blocks; idle_prompt does not', () => {
  expect(run(hook('UserPromptSubmit',1), hook('Notification',9,{notification_type:'permission_prompt', message:'Claude needs permission'})).state).toBe('blocked');
  expect(run(hook('Stop',1), hook('Notification',70,{notification_type:'idle_prompt'})).state).toBe('done-unseen');
});
test('Esc interrupt: no Stop; registry idle reconciles after RECONCILE_MS', () => {
  let s = run(hook('UserPromptSubmit',1000), {t:'registry', at:2000, status:'idle', since:2000});
  expect(s.state).toBe('working');
  s = reduce(s, {t:'tick', at:2000 + RECONCILE_MS + 1});
  expect(s).toMatchObject({state:'done-unseen', lastTurnEndedAt:2000});
});
test('stale busy after Stop does not flip back to working', () => {
  const s = run({t:'registry', at:5, status:'busy', since:5}, hook('UserPromptSubmit',6), hook('Stop',50), {t:'tick', at:60});
  expect(s.state).toBe('done-unseen');
});
test('registry busy newer than our state moves idle to working', () => {
  const s = run(hook('Stop',50), {t:'seen', at:60}, {t:'registry', at:100, status:'busy', since:100});
  expect(s.state).toBe('working');
});
test('seen: done-unseen -> idle; blocked is not cleared', () => {
  expect(run(hook('Stop',50), {t:'seen', at:60})).toMatchObject({state:'idle', seenAt:60});
  expect(run(hook('PermissionRequest',5,{tool_name:'Bash'}), {t:'seen', at:9}).state).toBe('blocked');
});
test('no timeout leaves Waiting', () => {
  expect(run(hook('Stop',50), {t:'tick', at:50 + 30*24*3600*1000}).state).toBe('done-unseen');
});
test('unhooked session follows the registry', () => {
  expect(run({t:'registry', at:1, status:'busy', since:1}).state).toBe('working');
  expect(run({t:'registry', at:1, status:'shell', since:1}).state).toBe('working');
  expect(run({t:'registry', at:1, status:'waiting', since:1, waitingFor:'permission'}).blocked).toEqual({kind:'question', text:'permission'});
  expect(run({t:'registry', at:1, status:'busy', since:1}, {t:'registry', at:9, status:'idle', since:9})).toMatchObject({state:'done-unseen', lastTurnEndedAt:9, hooked:false});
});
test('unhooked idle at startup respects seenAt', () => {
  const base = {...initial(0), lastTurnEndedAt: 100};
  expect(reduce({...base, seenAt: 100}, {t:'registry', at:200, status:'idle', since:100}).state).toBe('idle');
  expect(reduce({...base, seenAt: 50}, {t:'registry', at:200, status:'idle', since:100}).state).toBe('done-unseen');
});
test('StopFailure ends the turn', () => {
  expect(run(hook('UserPromptSubmit',1), hook('StopFailure',9))).toMatchObject({state:'done-unseen', lastMessage:'Stopped: API error'});
});
test('late subagent tool events after Stop do not hide a waiting session', () => {
  const done = run(hook('UserPromptSubmit',1), hook('Stop',50));
  expect(reduce(done, hook('PostToolUse',60,{tool_name:'Bash', agent_id:'a1'})).state).toBe('done-unseen');
  expect(reduce(done, hook('PreToolUse',61,{tool_name:'Read', agent_id:'a1'})).state).toBe('done-unseen');
});
test('main-agent tool event after Stop still means working', () => {
  const done = run(hook('UserPromptSubmit',1), hook('Stop',50));
  expect(reduce(done, hook('PreToolUse',60,{tool_name:'Read'})).state).toBe('working');
});

test('A1: inputKey is stable across key order; undefined input is empty', () => {
  expect(inputKey({b:1, a:{d:2, c:3}})).toBe(inputKey({a:{c:3, d:2}, b:1}));
  expect(inputKey(undefined)).toBe('');
});
test('A1: late PreToolUse of the blocked call does not clear the block', () => {
  const x = {tool_name:'Bash', tool_input:{command:'x'}};
  const asked = run(hook('PermissionRequest',21,x));
  const late = reduce(asked, hook('PreToolUse',22,x));
  expect(late.state).toBe('blocked');
  expect(reduce(late, hook('PreToolUse',5000,x)).state).toBe('blocked');
});
test('A1: another PreToolUse clears a permission block only after the grace period', () => {
  const asked = run(hook('PermissionRequest',21,{tool_name:'Bash', tool_input:{command:'x'}}));
  const early = reduce(asked, hook('PreToolUse',22,{tool_name:'Read', tool_input:{file_path:'/a'}}));
  expect(early.state).toBe('blocked');
  expect(early.activity).toBeDefined();
  expect(reduce(asked, hook('PreToolUse',21 + BLOCK_GRACE_MS,{tool_name:'Read', tool_input:{file_path:'/a'}})).state).toBe('working');
});
test('A1: PostToolUse clears only for the same tool and input', () => {
  const asked = run(hook('PermissionRequest',21,{tool_name:'WebFetch', tool_input:{url:'B'}}));
  expect(reduce(asked, hook('PostToolUse',30,{tool_name:'WebFetch', tool_input:{url:'A'}})).state).toBe('blocked');
  expect(reduce(asked, hook('PostToolUse',30,{tool_name:'WebFetch', tool_input:{url:'B'}})).state).toBe('working');
});
const ask = {tool_name:'AskUserQuestion', tool_input:{questions:[{question:'Which DB?'}]}};
test('A2: AskUserQuestion block records tool, inputKey and agentId', () => {
  const s = run(hook('PreToolUse',5,{...ask, agent_id:'a1'}));
  expect(s.blocked).toEqual({kind:'question', text:'Which DB?', tool:'AskUserQuestion', inputKey:inputKey(ask.tool_input), agentId:'a1'});
});
test('A2: the question\'s own PostToolUse clears it', () => {
  const s = run(hook('PreToolUse',5,ask));
  expect(reduce(s, hook('PostToolUse',9,ask)).state).toBe('working');
  expect(reduce(s, hook('PostToolUse',9,{...ask, agent_id:'a1'})).state).toBe('blocked');
});
test('A2: a PermissionRequest for AskUserQuestion keeps the question block', () => {
  const s = run(hook('PreToolUse',5,ask), hook('PermissionRequest',6,ask));
  expect(s.state).toBe('blocked');
  expect(s.blocked).toMatchObject({kind:'question', text:'Which DB?'});
});
test('A2: SubagentStop for the blocked agent clears the block', () => {
  const s = run(hook('PermissionRequest',5,{tool_name:'Bash', tool_input:{command:'x'}, agent_id:'a1'}));
  expect(reduce(s, hook('SubagentStop',9,{agent_id:'a2'})).state).toBe('blocked');
  expect(reduce(s, hook('SubagentStop',9,{agent_id:'a1'})).state).toBe('working');
});
test('A3: hooked session follows a newer registry waiting', () => {
  const s = run(hook('PreToolUse',10,{tool_name:'Bash'}), {t:'registry', at:20, status:'waiting', since:20});
  expect(s.state).toBe('blocked');
  expect(s.blocked).toEqual({kind:'question', text:'Waiting for input'});
  expect(run(hook('PreToolUse',10,{tool_name:'Bash'}), {t:'registry', at:20, status:'blocked', since:20, waitingFor:'permission'}).blocked)
    .toEqual({kind:'question', text:'permission'});
});
test('A3: older registry waiting is ignored', () => {
  expect(run(hook('PreToolUse',10,{tool_name:'Bash'}), {t:'registry', at:20, status:'waiting', since:5}).state).toBe('working');
});
test('A3: events still move a registry-blocked session on', () => {
  const s = run(hook('PreToolUse',10,{tool_name:'Bash'}), {t:'registry', at:20, status:'waiting', since:20});
  const w = reduce(s, hook('PreToolUse',30,{tool_name:'Read'}));
  expect(w.state).toBe('working');
  expect(reduce(w, {t:'tick', at:40}).state).toBe('working');
  expect(reduce(s, hook('Stop',30)).state).toBe('done-unseen');
});

test('SessionStart with a model sets it without changing the state', () => {
  const before = run(hook('UserPromptSubmit', 10));
  const s = reduce(before, hook('SessionStart', 20, { model: 'claude-fable-5-2' }));
  expect(s).toEqual({ ...before, model: 'claude-fable-5-2', modelAt: 20 });
});
test('SessionStart without a model keeps the known one', () => {
  const s = run(hook('SessionStart', 10, { model: 'claude-fable-5-2' }), hook('SessionStart', 20), hook('SessionStart', 30, { model: '' }));
  expect(s.model).toBe('claude-fable-5-2');
});
test('a model event replaces the model and nothing else', () => {
  const before = run(hook('SessionStart', 10, { model: 'claude-fable-5-2' }), hook('Stop', 20));
  expect(reduce(before, { t: 'model', at: 30, model: 'claude-opus-5-5' })).toEqual({ ...before, model: 'claude-opus-5-5', modelAt: 30 });
  expect(reduce(initial(0), { t: 'model', at: 30, model: 'claude-opus-5-5' }).hooked).toBe(false);
});
test('a model observed before the known one was learned does not replace it', () => {
  const s = run(hook('SessionStart', 100, { model: 'claude-opus-5-5' }));
  expect(reduce(s, { t: 'model', at: 50, model: 'claude-sonnet-5-5' }).model).toBe('claude-opus-5-5');
  expect(reduce(s, { t: 'model', at: 150, model: 'claude-sonnet-5-5' }).model).toBe('claude-sonnet-5-5');
});

const NOTE = (id: string, status = 'completed') =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>`;
const agentLaunch = (id: string, at: number) => hook('PostToolUse', at, { tool_name: 'Agent',
  tool_input: { description: 'Review', subagent_type: 'general-purpose' }, tool_response: { isAsync: true, agentId: id } });
const cmdLaunch = (id: string, at: number) => hook('PostToolUse', at, { tool_name: 'Bash',
  tool_input: { command: 'npm run dev' }, tool_response: { backgroundTaskId: id } });
const ids = (s: Tracked) => (s.background ?? []).map(t => t.id);

test('background: a launch is tracked and survives the end of the turn', () => {
  const s = run(hook('UserPromptSubmit', 10), agentLaunch('a1', 20), cmdLaunch('b1', 30), hook('Stop', 40));
  expect(ids(s)).toEqual(['a1', 'b1']);
  expect(s.state).toBe('done-unseen');
  expect(heldByBackground(s)).toBe(true);
});
test('background: the notification hook removes the task and starts the turn', () => {
  const s = run(hook('UserPromptSubmit', 10), cmdLaunch('b1', 30), hook('Stop', 40), hook('UserPromptSubmit', 50, { prompt: NOTE('b1') }));
  expect(s.background).toBeUndefined();
  expect(s).toMatchObject({ state: 'working', turnStartedAt: 50 });
});
test('background: a monitor event (no status) removes nothing', () => {
  const s = run(cmdLaunch('m1', 30), hook('UserPromptSubmit', 50, { prompt: '<task-notification>\n<task-id>m1</task-id>\n<event>x</event>\n</task-notification>' }));
  expect(ids(s)).toEqual(['m1']);
});
test('background: bg-ended removes the listed tasks', () => {
  const s = run(agentLaunch('a1', 20), agentLaunch('a2', 21), hook('Stop', 40));
  const one = reduce(s, { t: 'bg-ended', at: 50, ids: ['a1'] });
  expect(ids(one)).toEqual(['a2']);
  expect(heldByBackground(one)).toBe(true);
  const none = reduce(one, { t: 'bg-ended', at: 60, ids: ['a2'] });
  expect(none.background).toBeUndefined();
  expect(none.state).toBe('done-unseen');      // the hold ends; the real state shows
});
test('review focus 1: an end for an untracked task changes nothing', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40));
  expect(reduce(s, { t: 'bg-ended', at: 50, ids: ['zz'] })).toBe(s);
  expect(reduce(initial(0), { t: 'bg-ended', at: 50, ids: ['zz'] }).background).toBeUndefined();
});
test('review focus 2: duplicate launch and duplicate end', () => {
  const s = run(agentLaunch('a1', 20), agentLaunch('a1', 21), hook('Stop', 40));
  expect(ids(s)).toEqual(['a1']);
  const ended = reduce(reduce(s, { t: 'bg-ended', at: 50, ids: ['a1'] }), hook('UserPromptSubmit', 51, { prompt: NOTE('a1') }));
  expect(ended.background).toBeUndefined();
});
test('background: the stop tool removes its task', () => {
  const s = run(cmdLaunch('b1', 30), agentLaunch('a1', 31),
    hook('PostToolUse', 40, { tool_name: 'TaskStop', tool_input: { task_id: 'b1' }, tool_response: { task_id: 'b1' } }));
  expect(ids(s)).toEqual(['a1']);
});
test('background: agent events update its activity and never start a turn', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40),
    hook('PreToolUse', 60, { tool_name: 'Read', tool_input: { file_path: '/x/store.ts' }, agent_id: 'a1' }),
    hook('PostToolUse', 70, { tool_name: 'Read', agent_id: 'a1' }));
  expect(s.state).toBe('done-unseen');
  expect(s.background![0]).toMatchObject({ lastEventAt: 70 });
  expect(s.background![0].activity).toContain('store.ts');
});
test('background: bg-alive refreshes lastEventAt', () => {
  const s = reduce(run(agentLaunch('a1', 20)), { t: 'bg-alive', at: 900, ids: ['a1', 'zz'] });
  expect(s.background![0].lastEventAt).toBe(900);
});
test('background: a silent agent is dropped on tick after 30 minutes, a command never', () => {
  const s = run(agentLaunch('a1', 20), cmdLaunch('b1', 30), hook('Stop', 40));
  expect(ids(reduce(s, { t: 'tick', at: 20 + BG_AGENT_STALE_MS }))).toEqual(['a1', 'b1']);
  expect(ids(reduce(s, { t: 'tick', at: 21 + BG_AGENT_STALE_MS }))).toEqual(['b1']);
});
test('background: an agent the session is blocked on is not dropped', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40),
    hook('PermissionRequest', 50, { tool_name: 'Bash', tool_input: { command: 'x' }, agent_id: 'a1' }));
  expect(s.state).toBe('blocked');
  expect(ids(reduce(s, { t: 'tick', at: 51 + BG_AGENT_STALE_MS }))).toEqual(['a1']);
});
test('background: a new turn while an agent runs keeps the task, and the hold returns after it', () => {
  const s = run(agentLaunch('a1', 20), hook('Stop', 40), hook('UserPromptSubmit', 50, { prompt: 'hi' }));
  expect(s.state).toBe('working'); expect(heldByBackground(s)).toBe(false); expect(ids(s)).toEqual(['a1']);
  expect(heldByBackground(reduce(s, hook('Stop', 60)))).toBe(true);
});
test('background: a launch by a subagent is not tracked', () => {
  const s = run(hook('PostToolUse', 20, { tool_name: 'Bash', tool_input: {}, tool_response: { backgroundTaskId: 'b' }, agent_id: 'a9' }));
  expect(s.background).toBeUndefined();
});
