import { useEffect, useRef, useState } from 'preact/hooks';

const SHOW_MS = 6000;

/** A failure reason that shows for a few seconds, as useJump does. */
export function useFailure(): { failure: string | undefined; show: (reason: string) => void; clear: () => void } {
  const [failure, setFailure] = useState<string | undefined>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const clear = () => { clearTimeout(timer.current); setFailure(undefined); };
  const show = (reason: string) => {
    clearTimeout(timer.current);
    setFailure(reason);
    timer.current = setTimeout(() => setFailure(undefined), SHOW_MS);
  };
  return { failure, show, clear };
}
