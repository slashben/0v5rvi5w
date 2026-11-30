// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { PALETTE_SIZE, colorIndex } from './color';

describe('colorIndex', () => {
  it('same cwd → same index', () => {
    expect(colorIndex('/a/b')).toBe(colorIndex('/a/b'));
  });
  it('index within 0..PALETTE_SIZE-1', () => {
    for (const c of ['', '/', '/a', '/home/user/x', 'ünï']) {
      const i = colorIndex(c);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(PALETTE_SIZE);
    }
  });
  it("two different workspace paths get different indexes", () => {
    expect(colorIndex('/home/user/projects/workspace-alpha'))
      .not.toBe(colorIndex('/home/user/projects/workspace-beta'));
  });
});
