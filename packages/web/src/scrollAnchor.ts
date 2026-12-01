/** The item at the top of a scrolled list, and how far its top sits from the list's top edge. */
export type Anchor = { el: Element; offset: number };

/** The first child that reaches below the scroller's top edge, i.e. the topmost visible item. */
export function captureAnchor(scroller: HTMLElement): Anchor | undefined {
  const top = scroller.getBoundingClientRect().top;
  for (const el of Array.from(scroller.children)) {
    const r = el.getBoundingClientRect();
    if (r.bottom > top) return { el, offset: r.top - top };
  }
  return undefined;
}

/** Scrolls so the anchor sits where it was captured, after a reflow moved it. */
export function restoreAnchor(scroller: HTMLElement, a: Anchor): void {
  if (!scroller.contains(a.el)) return;
  const drift = a.el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - a.offset;
  scroller.scrollTop += drift;
}
