import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ColorMap, PALETTE_SIZE, hashColor } from './colors';

/** Workspace paths that all hash to the same color. */
function colliding(n: number): string[] {
  const out: string[] = [];
  const target = hashColor('/w/0');
  for (let i = 0; out.length < n; i++) if (hashColor(`/w/${i}`) === target) out.push(`/w/${i}`);
  return out;
}
const colorsOf = (m: ColorMap, cwds: string[], now = 0) => {
  const r = m.assign(cwds, now);
  return cwds.map(c => r.get(c)!.color);
};

describe('ColorMap', () => {
  it('a new workspace starts with its hashed color', () => {
    expect(colorsOf(new ColorMap(), ['/a'])).toEqual([hashColor('/a')]);
  });

  it('workspaces whose hashes collide still get different colors', () => {
    const cwds = colliding(3);
    const colors = colorsOf(new ColorMap(), cwds);
    expect(new Set(colors).size).toBe(3);
  });

  it('up to the palette size, every workspace has its own color', () => {
    const cwds = Array.from({ length: PALETTE_SIZE }, (_, i) => `/p/${i}`);
    const r = new ColorMap().assign(cwds, 0);
    expect(new Set(cwds.map(c => r.get(c)!.color)).size).toBe(PALETTE_SIZE);
    expect([...r.values()].some(w => w.shared)).toBe(false);
  });

  it('starting or closing another workspace does not recolor the ones on the board', () => {
    const [a, b, c] = colliding(3);
    const m = new ColorMap();
    const [ca, cb] = colorsOf(m, [a, b]);
    expect(colorsOf(m, [a, b, c]).slice(0, 2)).toEqual([ca, cb]);
    expect(colorsOf(m, [b, c])[0]).toBe(cb);
    expect(colorsOf(m, [b])[0]).toBe(cb);
  });

  it('a workspace that comes back gets its previous color when it is free', () => {
    const [a, b] = colliding(2);
    const m = new ColorMap();
    const [, cb] = colorsOf(m, [a, b]);
    colorsOf(m, []);
    expect(colorsOf(m, [b])).toEqual([cb]); // not its hashed color, which is a's
  });

  it('a workspace that comes back takes another color when its old one is taken', () => {
    const [a, b, c] = colliding(3);
    const m = new ColorMap();
    const [, cb] = colorsOf(m, [a, b]);
    colorsOf(m, [a]);
    const [, cc] = colorsOf(m, [a, c]); // c takes b's old color
    expect(cc).toBe(cb);
    expect(new Set(colorsOf(m, [a, c, b])).size).toBe(3);
  });

  it('more workspaces than colors: the extra one reuses a color and both are flagged shared', () => {
    const cwds = Array.from({ length: PALETTE_SIZE + 1 }, (_, i) => `/p/${i}`);
    const r = new ColorMap().assign(cwds, 0);
    const shared = cwds.filter(c => r.get(c)!.shared);
    expect(shared).toHaveLength(2);
    expect(r.get(shared[0])!.color).toBe(r.get(shared[1])!.color);
  });

  it('the shared flag clears once a workspace leaves', () => {
    const cwds = Array.from({ length: PALETTE_SIZE + 1 }, (_, i) => `/p/${i}`);
    const m = new ColorMap();
    const r = m.assign(cwds, 0);
    const gone = cwds.find(c => r.get(c)!.shared)!;
    const after = m.assign(cwds.filter(c => c !== gone), 1);
    expect([...after.values()].some(w => w.shared)).toBe(false);
  });

  it('colors survive a restart', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'colors-')), 'colors.json');
    const [a, b] = colliding(2);
    const before = colorsOf(new ColorMap(path), [a, b]);
    // After a restart b arrives first: it must still get its own color back, not the hashed one.
    expect(colorsOf(new ColorMap(path), [b, a]).reverse()).toEqual(before);
  });

  it('a corrupt or invalid file is ignored', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'colors-')), 'colors.json');
    writeFileSync(path, '{"/a":{"color":99,"at":1},"/b":"x"');
    expect(colorsOf(new ColorMap(path), ['/a'])).toEqual([hashColor('/a')]);
    writeFileSync(path, '{"/a":{"color":99,"at":1}}');
    expect(colorsOf(new ColorMap(path), ['/a'])).toEqual([hashColor('/a')]);
  });

  it('remembers at most 64 workspaces that left the board, dropping the oldest', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'colors-')), 'colors.json');
    const m = new ColorMap(path);
    for (let i = 0; i < 70; i++) m.assign([`/p/${i}`], i);
    const saved = Object.keys(JSON.parse(readFileSync(path, 'utf8')));
    expect(saved).toHaveLength(64);
    expect(saved).not.toContain('/p/0');
    expect(saved).toContain('/p/69');
  });
});
