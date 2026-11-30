import { useEffect, useRef, useState } from 'preact/hooks';
import { jump, markSeen } from './api';

const SHOW_MS = 6000;

/** Jumps to a session's terminal, marks it seen if the jump worked, and exposes a failure reason for a few seconds. */
export function useJump(key: string): { failure: string | undefined; run: () => Promise<void> } {
  const [failure, setFailure] = useState<string | undefined>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const run = async () => {
    const r = await jump(key);
    clearTimeout(timer.current);
    if (r.ok) { void markSeen(key); setFailure(undefined); return; }
    setFailure(r.reason ?? 'jump failed');
    timer.current = setTimeout(() => setFailure(undefined), SHOW_MS);
  };
  return { failure, run };
}
