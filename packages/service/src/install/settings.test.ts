import { describe, expect, it } from 'vitest';
import { addHooks, HOOK_EVENTS, MARKER, removeHooks } from './settings.js';

const CMD = '/home/u/.local/share/0v5rvi5w/hook.sh';
const ben = () => ({ model: 'x', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk-rewrite.sh' }] }] } });

describe('settings', () => {
  it('adds a group for every HOOK_EVENTS entry to empty settings', () => {
    const out = addHooks({}, CMD);
    expect(Object.keys(out.hooks).sort()).toEqual([...HOOK_EVENTS].sort());
    for (const ev of HOOK_EVENTS) {
      expect(out.hooks[ev]).toEqual([{ hooks: [{ type: 'command', command: CMD, async: true, timeout: 5 }] }]);
    }
  });
  it('preserves an existing PreToolUse group and other top-level keys', () => {
    const out = addHooks(ben(), CMD);
    expect(out.model).toBe('x');
    expect(out.hooks.PreToolUse).toHaveLength(2);
    expect(out.hooks.PreToolUse[0]).toEqual(ben().hooks.PreToolUse[0]);
    expect(out.hooks.PreToolUse[1].hooks[0].command).toBe(CMD);
  });
  it('does not mutate its input', () => {
    const input = ben();
    addHooks(input, CMD);
    expect(input).toEqual(ben());
  });
  it('running addHooks twice equals running it once', () => {
    for (const s of [{}, ben()]) expect(addHooks(addHooks(s, CMD), CMD)).toEqual(addHooks(s, CMD));
  });
  it('removeHooks(addHooks(x)) deep-equals x', () => {
    expect(removeHooks(addHooks({}, CMD))).toEqual({});
    expect(removeHooks(addHooks(ben(), CMD))).toEqual(ben());
  });
  it('removeHooks leaves foreign hooks untouched', () => {
    const s = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] } };
    expect(removeHooks(s)).toEqual(s);
    expect(CMD).toContain(MARKER);
  });
  it('addHooks throws on an unexpected hooks shape', () => {
    expect(() => addHooks({ hooks: [] }, CMD)).toThrow(/hooks/);
    expect(() => addHooks({ hooks: { Stop: {} } }, CMD)).toThrow(/Stop/);
  });
});
