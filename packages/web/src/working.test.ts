import { describe, expect, it } from 'vitest';
import { elapsed, glyphAt } from './working';

describe('elapsed', () => {
  it('formats seconds, minutes and hours like the terminal', () => {
    expect(elapsed(0)).toBe('0s');
    expect(elapsed(12_400)).toBe('12s');
    expect(elapsed(-5)).toBe('0s');
    expect(elapsed(65_000)).toBe('1m 05s');
    expect(elapsed(3_725_000)).toBe('1h 02m');
  });
});

describe('glyphAt', () => {
  it('cycles through the glyphs and back', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(glyphAt).join('')).toBe('·✢✳✶✻✽✻✶✳✢·');
  });
});
