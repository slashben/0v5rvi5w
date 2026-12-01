// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { captureAnchor, restoreAnchor } from './scrollAnchor';

const rect = (el: Element, top: number, bottom: number) =>
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top, bottom } as DOMRect);

function scroller(children: [number, number][]) {
  const s = document.createElement('div');
  rect(s, 100, 300);
  const kids = children.map(([t, b]) => { const c = document.createElement('div'); rect(c, t, b); s.append(c); return c; });
  return { s, kids };
}

describe('scroll anchor', () => {
  it('captures the first child that reaches below the top edge', () => {
    const { s, kids } = scroller([[40, 90], [90, 150], [150, 200]]);
    expect(captureAnchor(s)).toEqual({ el: kids[1], offset: -10 });
  });

  it('returns undefined for an empty scroller', () => {
    expect(captureAnchor(scroller([]).s)).toBeUndefined();
  });

  it('restore moves scrollTop by how far the anchor drifted', () => {
    const { s, kids } = scroller([[90, 150]]);
    s.scrollTop = 500;
    rect(kids[0], 60, 120);
    restoreAnchor(s, { el: kids[0], offset: -10 });
    expect(s.scrollTop).toBe(470);
  });

  it('restore ignores an anchor that is no longer in the scroller', () => {
    const { s, kids } = scroller([[90, 150]]);
    s.scrollTop = 500;
    kids[0].remove();
    restoreAnchor(s, { el: kids[0], offset: -10 });
    expect(s.scrollTop).toBe(500);
  });
});
