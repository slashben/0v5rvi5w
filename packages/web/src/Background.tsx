import { useEffect, useState } from 'preact/hooks';
import type { BgTaskView } from '@0v5rvi5w/service/store';
import { elapsed } from './spinner';

/** The session's running background tasks: what each is, for how long, and what an agent is doing now. */
export function Background({ tasks }: { tasks: BgTaskView[] }) {
  // Its own clock: the running times show seconds, and the board's clock is much slower.
  const [now, setNow] = useState(() => Date.now());
  const some = tasks.length > 0;
  useEffect(() => {
    if (!some) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [some]);
  if (!some) return null;
  return (
    <ul class="bg-list" aria-label="Background tasks">
      {tasks.map(t => (
        <li key={t.id} title={t.label}>
          <span class="bg-mark" aria-hidden="true">⧗</span>
          <span class="bg-label">{t.kind === 'agent' ? t.label : `${t.kind}: ${t.label}`}</span>
          {t.activity && <span class="bg-activity">{t.activity}</span>}
          <span class="bg-time">{elapsed(now - t.startedAt)}</span>
        </li>
      ))}
    </ul>
  );
}
