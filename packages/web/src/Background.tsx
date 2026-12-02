import type { BgTaskView } from '@0v5rvi5w/service/store';
import { elapsed } from './working';

/** The session's running background tasks: what each is, for how long, and what an agent is doing now. */
export function Background({ tasks, now }: { tasks: BgTaskView[]; now: number }) {
  if (tasks.length === 0) return null;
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
