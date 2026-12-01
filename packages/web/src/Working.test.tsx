// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/preact';
import { Working } from './Working';

const T0 = new Date('2026-12-01T10:00:00Z').getTime();
const glyph = (c: Element) => c.querySelector('.glyph')!.textContent;

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Working', () => {
  it('shows the label and elapsed time', () => {
    render(<Working label="Running npm test" startedAt={T0 - 12_000} />);
    const s = screen.getByRole('status');
    expect(s.textContent).toContain('Running npm test');
    expect(s.textContent).toContain('12s');
  });

  it('the ticking time is hidden from screen readers, so the status is not announced every second', () => {
    const { container } = render(<Working label="Thinking…" startedAt={T0 - 12_000} />);
    const time = container.querySelector('.elapsed');
    expect(time?.textContent).toBe('12s');
    expect(time?.getAttribute('aria-hidden')).toBe('true');
  });

  it('elapsed time follows the clock, not the tick count', () => {
    render(<Working label="x" startedAt={T0 - 12_000} />);
    vi.setSystemTime(T0 + 60_000);
    act(() => { vi.advanceTimersByTime(1_000); });
    // setSystemTime jumps 60 s at once; advancing the timer by 1 s moves the clock one more second.
    expect(screen.getByRole('status').textContent).toContain('1m 13s');
  });

  it('glyph changes over time', () => {
    const { container } = render(<Working label="x" startedAt={T0} />);
    const before = glyph(container);
    act(() => { vi.advanceTimersByTime(150); });
    expect(glyph(container)).not.toBe(before);
  });

  it('reduced motion shows a static glyph', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('prefers-reduced-motion: reduce'), media: q, addEventListener() {}, removeEventListener() {} }));
    const { container } = render(<Working label="x" startedAt={T0} />);
    expect(glyph(container)).toBe('✻');
    vi.setSystemTime(T0 + 5_000);
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(glyph(container)).toBe('✻');
    expect(screen.getByRole('status').textContent).toContain('6s');
  });
});
