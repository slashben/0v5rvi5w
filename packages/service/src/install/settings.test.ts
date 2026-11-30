import { describe, expect, it } from 'vitest';
import { addHooks, HOOK_EVENTS, MARKERS, removeHooks } from './settings.js';

const CMD = '/home/u/.local/share/0v5rvi5w/hook.sh';
const ASK = '/home/u/.local/share/0v5rvi5w/ask.sh';
const ben = () => ({ model: 'x', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk-rewrite.sh' }] }] } });

describe('settings', () => {
  it('adds a group for every HOOK_EVENTS entry to empty settings', () => {
    const out = addHooks({}, CMD, ASK);
    expect(Object.keys(out.hooks).sort()).toEqual([...HOOK_EVENTS].sort());
    for (const ev of HOOK_EVENTS.filter(e => e !== 'PermissionRequest')) {
      expect(out.hooks[ev]).toEqual([{ hooks: [{ type: 'command', command: CMD, async: true, timeout: 5 }] }]);
    }
  });
  it('preserves an existing PreToolUse group and other top-level keys', () => {
    const out = addHooks(ben(), CMD, ASK);
    expect(out.model).toBe('x');
    expect(out.hooks.PreToolUse).toHaveLength(2);
    expect(out.hooks.PreToolUse[0]).toEqual(ben().hooks.PreToolUse[0]);
    expect(out.hooks.PreToolUse[1].hooks[0].command).toBe(CMD);
  });
  it('does not mutate its input', () => {
    const input = ben();
    addHooks(input, CMD, ASK);
    expect(input).toEqual(ben());
  });
  it('running addHooks twice equals running it once', () => {
    for (const s of [{}, ben()]) expect(addHooks(addHooks(s, CMD, ASK), CMD, ASK)).toEqual(addHooks(s, CMD, ASK));
  });
  it('removeHooks(addHooks(x)) deep-equals x', () => {
    expect(removeHooks(addHooks({}, CMD, ASK))).toEqual({});
    expect(removeHooks(addHooks(ben(), CMD, ASK))).toEqual(ben());
  });
  it('removeHooks leaves foreign hooks untouched', () => {
    const s = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] } };
    expect(removeHooks(s)).toEqual(s);
    expect(CMD).toContain(MARKERS[0]);
    expect(ASK).toContain(MARKERS[1]);
  });
  it('addHooks throws on an unexpected hooks shape', () => {
    expect(() => addHooks({ hooks: [] }, CMD, ASK)).toThrow(/hooks/);
    expect(() => addHooks({ hooks: { Stop: {} } }, CMD, ASK)).toThrow(/Stop/);
  });
  it('PermissionRequest uses the blocking ask command; other events keep the async hook', () => {
    const out = addHooks({}, '/x/0v5rvi5w/hook.sh', '/x/0v5rvi5w/ask.sh');
    expect(out.hooks.PermissionRequest).toEqual([{ hooks: [{ type: 'command', command: '/x/0v5rvi5w/ask.sh', timeout: 86400 }] }]);
    expect(out.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: '/x/0v5rvi5w/hook.sh', async: true, timeout: 5 }] }]);
  });
  it('upgrading replaces the phase 1 PermissionRequest entry and keeps foreign groups', () => {
    const foreign = { hooks: [{ type: 'command', command: 'other.sh' }] };
    const phase1 = { hooks: { PermissionRequest: [foreign, { hooks: [{ type: 'command', command: CMD, async: true, timeout: 5 }] }] } };
    const out = addHooks(phase1, CMD, ASK);
    expect(out.hooks.PermissionRequest).toEqual([foreign, { hooks: [{ type: 'command', command: ASK, timeout: 86400 }] }]);
  });
  it('removeHooks removes both kinds', () => {
    const foreign = { hooks: [{ type: 'command', command: 'other.sh' }] };
    expect(removeHooks(addHooks({ hooks: { PermissionRequest: [foreign] } }, CMD, ASK))).toEqual({ hooks: { PermissionRequest: [foreign] } });
    expect(removeHooks({ hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: ASK }] }] } })).toEqual({});
  });
});
