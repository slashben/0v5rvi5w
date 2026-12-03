import { describe, expect, it } from 'vitest';
import { buildState, workspacePathOf, latestOnly, parseShow, parseType, reconnectDelay, shownReply, typedReply } from './protocol.js';

describe('protocol', () => {
  it('buildState skips undefined pids and maps a missing active terminal to null', () => {
    expect(buildState(undefined, [1, undefined, 3], undefined, false)).toEqual({
      type: 'state', workspaceName: '', terminalPids: [1, 3], activePid: null, focused: false,
    });
    expect(buildState('w', [5], 5, true)).toMatchObject({ workspaceName: 'w', activePid: 5, focused: true });
  });
  it('buildState carries the workspace path only when there is one', () => {
    expect(buildState('w', [5], 5, true, '/w/proj')).toMatchObject({ workspaceName: 'w', workspacePath: '/w/proj' });
    expect('workspacePath' in buildState('w', [5], 5, true)).toBe(false);
  });
  it('workspacePathOf: the saved workspace file, or the folder of a single-folder window, local files only', () => {
    const f = (fsPath: string, scheme = 'file') => ({ scheme, fsPath });
    expect(workspacePathOf(f('/w/all.code-workspace'), [f('/w/a'), f('/w/b')])).toBe('/w/all.code-workspace');
    expect(workspacePathOf(undefined, [f('/w/proj')])).toBe('/w/proj');
    // an unsaved multi-folder workspace: opening one of its folders would open another window
    expect(workspacePathOf(f('/x/Untitled-1', 'untitled'), [f('/w/a'), f('/w/b')])).toBeUndefined();
    expect(workspacePathOf(f('/x/Untitled-1', 'untitled'), [f('/w/a')])).toBeUndefined();
    expect(workspacePathOf(undefined, [f('/w/a'), f('/w/b')])).toBeUndefined();
    expect(workspacePathOf(undefined, [f('/w/proj', 'vscode-remote')])).toBeUndefined();
    expect(workspacePathOf(f('/w/all.code-workspace', 'vscode-remote'), [f('/w/a')])).toBeUndefined();
    expect(workspacePathOf(undefined, [])).toBeUndefined();
    expect(workspacePathOf(undefined, undefined)).toBeUndefined();
  });
  it('parseShow accepts only well-formed show frames', () => {
    expect(parseShow('{"type":"show","id":"a","pid":7}')).toEqual({ id: 'a', pid: 7 });
    expect(parseShow('{"type":"show","id":"a"}')).toBeUndefined();
    expect(parseShow('nope')).toBeUndefined();
  });
  it('shownReply serialises the reply', () => {
    expect(JSON.parse(shownReply('a', true))).toEqual({ type: 'shown', id: 'a', ok: true });
  });
  it('reconnectDelay is 5 s unless disposed', () => {
    expect(reconnectDelay(false)).toBe(5000);
    expect(reconnectDelay(true)).toBeUndefined();
  });
  it('latestOnly lets only the newest call send', async () => {
    const begin = latestOnly();
    const sent: string[] = [];
    const run = async (name: string, delay: number): Promise<void> => {
      const isLatest = begin();
      await new Promise(r => setTimeout(r, delay));
      if (isLatest()) sent.push(name);
    };
    await Promise.all([run('older', 20), run('newer', 1)]);
    expect(sent).toEqual(['newer']);
  });

  it('parses a type frame', () => expect(parseType('{"type":"type","id":"a","pid":5,"text":"x"}')).toEqual({ id: 'a', pid: 5, text: 'x' }));
  it.each(['{"type":"type","id":"a","pid":5}', '{"type":"type","id":"a","pid":5,"text":""}', '{"type":"show","id":"a","pid":5}', 'nope'])(
    'rejects %s', raw => expect(parseType(raw)).toBeUndefined());
  it('rejects text over 200000 chars', () =>
    expect(parseType(JSON.stringify({ type: 'type', id: 'a', pid: 5, text: 'x'.repeat(200_001) }))).toBeUndefined());
  it('typedReply', () => expect(JSON.parse(typedReply('a', true))).toEqual({ type: 'typed', id: 'a', ok: true }));
});
