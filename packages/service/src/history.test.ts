import { describe, expect, test } from 'vitest';
import { MODELS } from './launch.js';
import { CHUNK, History, encodeFolder, parseHead, parseTail, type HistoryDeps } from './history.js';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';

const line = (o: unknown) => JSON.stringify(o);
const transcript = (cwd: string, tail: unknown[] = [{ type: 'last-prompt', lastPrompt: 'hello' }]) =>
  [line({ type: 'user', cwd, message: { role: 'user', content: 'x' } }), ...tail.map(line)].join('\n') + '\n';

interface FakeFile { text: string; mtimeMs: number }
function fakeFs(files: Record<string, FakeFile>, dirs: string[] = [], unreadable: string[] = []) {
  const reads: { path: string; start: number; length: number }[] = [];
  const deps: HistoryDeps = {
    readdir: p => {
      if (unreadable.includes(p)) throw new Error('EACCES');
      const pre = p.replace(/\/$/, '') + '/';
      const names = new Set<string>();
      for (const f of [...Object.keys(files), ...dirs]) if (f.startsWith(pre)) names.add(f.slice(pre.length).split('/')[0]);
      if (names.size === 0 && !dirs.includes(p)) throw new Error('ENOENT');
      return [...names];
    },
    stat: p => {
      const f = files[p];
      if (f) return { size: Buffer.byteLength(f.text), mtimeMs: f.mtimeMs, isFile: true };
      if (dirs.includes(p) || Object.keys(files).some(k => k.startsWith(p + '/'))) return { size: 0, mtimeMs: 0, isFile: false };
      return undefined;
    },
    read: (p, start, length) => {
      if (unreadable.includes(p)) return undefined;
      reads.push({ path: p, start, length });
      return Buffer.from(files[p].text).subarray(start, start + length).toString('utf8');
    },
    isDir: p => (p.startsWith('/w/') ? 'dir' : 'missing'),
  };
  return { deps, reads };
}

const C = '/h/.claude';
const P = '/h/.claude-personal';
const tpath = (config: string, cwd: string, id: string) => `${config}/projects/${encodeFolder(cwd)}/${id}.jsonl`;

describe('encodeFolder', () => {
  test('replaces every non-alphanumeric character with -', () => {
    expect(encodeFolder('/tmp/claude-1000/x.y')).toBe('-tmp-claude-1000-x-y');
  });
});

describe('parseHead', () => {
  const folder = encodeFolder('/w/a');
  test('returns the first cwd when it encodes to the folder', () => {
    expect(parseHead(line({ type: 'x' }) + '\n' + line({ cwd: '/w/a' }) + '\n' + line({ cwd: '/w/b' }) + '\n', folder)).toBe('/w/a');
  });
  test('a mismatch, a relative path or no cwd gives undefined', () => {
    expect(parseHead(line({ cwd: '/w/b' }) + '\n', folder)).toBeUndefined();
    expect(parseHead(line({ cwd: 'w/a' }) + '\n', encodeFolder('w/a'))).toBeUndefined();
    expect(parseHead(line({ type: 'x' }) + '\n', folder)).toBeUndefined();
  });
  test('a cut last line is ignored', () => {
    expect(parseHead(line({ type: 'x' }) + '\n{"cwd":"/w/a"', folder)).toBeUndefined();
  });
});

describe('parseTail', () => {
  test('takes the last of each record', () => {
    const t = [
      { type: 'custom-title', customTitle: 'old' }, { type: 'ai-title', aiTitle: 't1' }, { type: 'last-prompt', lastPrompt: 'p1' },
      { type: 'assistant', message: { model: 'claude-fable-5-2' } },
      { type: 'custom-title', customTitle: 'new' }, { type: 'ai-title', aiTitle: 't2' }, { type: 'last-prompt', lastPrompt: 'p2' },
      { type: 'assistant', message: { model: 'claude-opus-5-5' } },
    ].map(line).join('\n');
    expect(parseTail(t, false)).toEqual({ name: 'new', title: 't2', lastPrompt: 'p2', model: 'claude-opus-5-5' });
  });
  test('a later non-model value does not replace the model', () => {
    const t = [{ type: 'assistant', message: { model: 'claude-opus-5-5' } }, { type: 'assistant', message: { model: '<synthetic>' } }].map(line).join('\n');
    expect(parseTail(t, false).model).toBe('claude-opus-5-5');
  });
  test('review focus 1: the partial first line, invalid JSON, null and non-objects are ignored', () => {
    const t = ['ompt":"cut"}', '{not json', 'null', '42', '"s"', line({ type: 'last-prompt', lastPrompt: 'ok' })].join('\n');
    expect(parseTail(t, true)).toEqual({ lastPrompt: 'ok' });
    expect(parseTail(line({ type: 'last-prompt', lastPrompt: 'first' }) + '\n', true)).toEqual({});
    expect(parseTail(line({ type: 'last-prompt', lastPrompt: 'first' }) + '\n', false)).toEqual({ lastPrompt: 'first' });
  });
});

describe('History.scan', () => {
  test('lists top-level session transcripts with their records', () => {
    const files = {
      [tpath(C, '/w/a', S1)]: { text: transcript('/w/a', [{ type: 'custom-title', customTitle: 'n' }, { type: 'last-prompt', lastPrompt: 'p' }]), mtimeMs: 5 },
      [`${C}/projects/${encodeFolder('/w/a')}/notes.jsonl`]: { text: transcript('/w/a'), mtimeMs: 5 },
      [`${C}/projects/${encodeFolder('/w/a')}/${S1}/subagents/${S2}.jsonl`]: { text: transcript('/w/a'), mtimeMs: 5 },
    };
    const { deps } = fakeFs(files);
    expect(new History(() => [C], '/h', deps).scan()).toEqual([
      { sessionId: S1, configDir: C, cwd: '/w/a', name: 'n', lastPrompt: 'p', lastActive: 5 },
    ]);
  });
  test('reads a small file once and a large file as head and tail', () => {
    const small = transcript('/w/a');
    const big = transcript('/w/b', [{ type: 'x', pad: 'y'.repeat(3 * CHUNK) }, { type: 'last-prompt', lastPrompt: 'end' }]);
    const { deps, reads } = fakeFs({ [tpath(C, '/w/a', S1)]: { text: small, mtimeMs: 1 }, [tpath(C, '/w/b', S2)]: { text: big, mtimeMs: 2 } });
    const out = new History(() => [C], '/h', deps).scan();
    expect(out.map(e => e.lastPrompt).sort()).toEqual(['end', 'hello']);
    expect(reads.filter(r => r.path === tpath(C, '/w/a', S1))).toHaveLength(1);
    const size = Buffer.byteLength(big);
    expect(reads.filter(r => r.path === tpath(C, '/w/b', S2))).toEqual([
      { path: tpath(C, '/w/b', S2), start: 0, length: CHUNK },
      { path: tpath(C, '/w/b', S2), start: size - CHUNK, length: CHUNK },
    ]);
  });
  test('skips no prompt, a head mismatch, and unreadable files and folders', () => {
    const files = {
      [tpath(C, '/w/a', S1)]: { text: transcript('/w/a', [{ type: 'ai-title', aiTitle: 't' }]), mtimeMs: 1 },
      [`${C}/projects/${encodeFolder('/w/a')}/${S2}.jsonl`]: { text: transcript('/w/other'), mtimeMs: 1 },
      [tpath(C, '/w/c', S3)]: { text: transcript('/w/c'), mtimeMs: 1 },
      [tpath(P, '/w/d', S3)]: { text: transcript('/w/d'), mtimeMs: 1 },
    };
    const { deps } = fakeFs(files, [], [tpath(C, '/w/c', S3), `${P}/projects`]);
    expect(new History(() => [C, P, '/nowhere'], '/h', deps).scan()).toEqual([]);
  });
  test('scans the folders that are configured at the time of the scan', () => {
    const files: Record<string, FakeFile> = {
      [tpath(C, '/w/a', S1)]: { text: transcript('/w/a'), mtimeMs: 1 },
      [tpath(P, '/w/b', S2)]: { text: transcript('/w/b'), mtimeMs: 1 },
    };
    let dirs = [C];
    const h = new History(() => dirs, '/h', fakeFs(files).deps);
    expect(h.scan().map(e => e.sessionId)).toEqual([S1]);
    dirs = [C, P];
    expect(h.scan().map(e => e.sessionId).sort()).toEqual([S1, S2].sort());
    dirs = [P];
    expect(h.scan().map(e => e.sessionId)).toEqual([S2]);
  });
  test('review focus 5: unchanged files are not read again; changed are; deleted disappear', () => {
    const files: Record<string, FakeFile> = {
      [tpath(C, '/w/a', S1)]: { text: transcript('/w/a'), mtimeMs: 1 },
      [tpath(C, '/w/b', S2)]: { text: transcript('/w/b'), mtimeMs: 1 },
    };
    const { deps, reads } = fakeFs(files);
    const h = new History(() => [C], '/h', deps);
    h.scan();
    const n = reads.length;
    expect(h.scan()).toHaveLength(2);
    expect(reads.length).toBe(n);
    files[tpath(C, '/w/a', S1)] = { text: transcript('/w/a', [{ type: 'last-prompt', lastPrompt: 'again' }]), mtimeMs: 2 };
    delete files[tpath(C, '/w/b', S2)];
    const out = h.scan();
    expect(out).toEqual([{ sessionId: S1, configDir: C, cwd: '/w/a', lastPrompt: 'again', lastActive: 2 }]);
    expect(reads.length).toBe(n + 1);
  });
});

describe('History.list and find', () => {
  const setup = () => {
    const files = {
      [tpath(C, '/w/a', S1)]: { text: transcript('/w/a', [{ type: 'ai-title', aiTitle: 'T'.repeat(250) }, { type: 'last-prompt', lastPrompt: 'a\x1b[1m' + 'p'.repeat(400) }]), mtimeMs: 10 },
      [tpath(P, '/w/a', S2)]: { text: transcript('/w/a', [{ type: 'last-prompt', lastPrompt: 'newer' }, { type: 'assistant', message: { model: 'claude-opus-5-5' } }]), mtimeMs: 30 },
      [tpath(C, '/w/b', S3)]: { text: transcript('/w/b'), mtimeMs: 20 },
      [tpath(C, '/gone', '44444444-4444-4444-8444-444444444444')]: { text: transcript('/gone'), mtimeMs: 40 },
    };
    return new History(() => [C, P], '/h', fakeFs(files).deps);
  };
  test('groups by workspace, newest first, without running sessions or missing folders', () => {
    const l = setup().list(new Set([S3]));
    expect(l.home).toBe('/h');
    expect(l.models).toEqual([...MODELS]);
    expect(l.workspaces.map(w => [w.cwd, w.lastActive])).toEqual([['/w/a', 30]]);
    expect(l.workspaces[0].sessions.map(s => [s.sessionId, s.configDir])).toEqual([[S2, P], [S1, C]]);
    expect(l.workspaces[0].sessions[0].model).toBe('claude-opus-5-5');
  });
  test('truncates and strips control characters', () => {
    const s = setup().list(new Set()).workspaces.find(w => w.cwd === '/w/a')!.sessions.find(r => r.sessionId === S1)!;
    expect(s.title).toHaveLength(200);
    expect(s.lastPrompt).toHaveLength(300);
    expect(s.lastPrompt.startsWith('a[1m')).toBe(true);
  });
  test('find refuses unknown, running and folderless sessions', () => {
    const h = setup();
    expect(h.find(42, new Set())).toEqual({ ok: false, reason: 'session not found' });
    expect(h.find('nope', new Set())).toEqual({ ok: false, reason: 'session not found' });
    expect(h.find(S3, new Set([S3]))).toEqual({ ok: false, reason: 'session is already running' });
    expect(h.find('44444444-4444-4444-8444-444444444444', new Set())).toEqual({ ok: false, reason: 'folder not found' });
    const r = h.find(S1, new Set());
    expect(r.ok && r.entry.lastPrompt.length).toBeGreaterThan(300);
    expect(r.ok && r.entry.configDir).toBe(C);
  });
});

describe('History.restoreRows', () => {
  const G = '44444444-4444-4444-8444-444444444444';
  const setup = () => {
    const files = {
      [tpath(C, '/w/a', S1)]: { text: transcript('/w/a', [{ type: 'ai-title', aiTitle: 'T'.repeat(250) }, { type: 'custom-title', customTitle: 'named' }, { type: 'last-prompt', lastPrompt: 'p'.repeat(400) }]), mtimeMs: 10 },
      [tpath(P, '/w/a', S2)]: { text: transcript('/w/a', [{ type: 'last-prompt', lastPrompt: 'newer' }]), mtimeMs: 30 },
      [tpath(C, '/w/b', S3)]: { text: transcript('/w/b'), mtimeMs: 20 },
      [tpath(C, '/gone', G)]: { text: transcript('/gone', [{ type: 'ai-title', aiTitle: 'gone title' }, { type: 'last-prompt', lastPrompt: 'x' }]), mtimeMs: 40 },
    };
    return new History(() => [C, P], '/h', fakeFs(files).deps);
  };
  test('running IDs are left out', () => {
    const v = setup().restoreRows([S1, S3], new Set([S3]));
    expect(v.sessions.map(r => r.sessionId)).toEqual([S1]);
    expect(v.home).toBe('/h');
  });
  test('a scanned session with an existing folder is restorable, with its details clipped', () => {
    const [r] = setup().restoreRows([S1], new Set()).sessions;
    expect(r).toMatchObject({ sessionId: S1, restorable: true, cwd: '/w/a', configDir: C, name: 'named', lastActive: 10 });
    expect(r.title).toHaveLength(200);
    expect(r.lastPrompt).toHaveLength(300);
    expect(r.reason).toBeUndefined();
  });
  test('an ID the scan does not find is unrestorable: session not found', () => {
    expect(setup().restoreRows(['nope'], new Set()).sessions).toEqual([{ sessionId: 'nope', restorable: false, reason: 'session not found' }]);
  });
  test('a session whose folder is missing is unrestorable: folder not found, with its details', () => {
    const [r] = setup().restoreRows([G], new Set()).sessions;
    expect(r).toMatchObject({ sessionId: G, restorable: false, reason: 'folder not found', cwd: '/gone', title: 'gone title' });
  });
  test('restorable first, then newest activity first', () => {
    const v = setup().restoreRows(['nope', S1, G, S3, S2], new Set());
    expect(v.sessions.map(r => r.sessionId)).toEqual([S2, S3, S1, G, 'nope']);
  });
});
