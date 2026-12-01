import { expect, test } from 'vitest';
import { BLOCK_GRACE_MS, initial, inputKey, reduce, RECONCILE_MS } from './state.js';
import type { Ev, HookPayload } from './types.js';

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
