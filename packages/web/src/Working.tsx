import { useEffect, useState } from 'preact/hooks';
import { STATIC_GLYPH, elapsed, glyphAt } from './working';

const STEP_MS = 130;

const reducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The line at the bottom of the transcript while the session works: a turning glyph, what it is doing, for how long. */
export function Working({ label, startedAt }: { label: string; startedAt: number }) {
  const [still] = useState(reducedMotion);
  const [step, setStep] = useState(0);
  const [, setTick] = useState(0);

  useEffect(() => {
    const clock = setInterval(() => setTick(t => t + 1), 1000);
    const spin = still ? undefined : setInterval(() => setStep(s => s + 1), STEP_MS);
    return () => { clearInterval(clock); if (spin) clearInterval(spin); };
  }, [still]);

  return (
    <div class="item working" role="status">
      <span class="glyph" aria-hidden="true">{still ? STATIC_GLYPH : glyphAt(step)}</span>
      {` ${label} · `}
      {/* Changes every second: inside the status region it would be read out each time. */}
      <span class="elapsed" aria-hidden="true">{elapsed(Date.now() - startedAt)}</span>
    </div>
  );
}
