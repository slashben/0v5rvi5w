import type { Asks } from './asks.js';
import type { Store } from './store.js';

/**
 * The held-asks step of the service's 1 s tick. Releases asks whose session is gone, whose key now
 * belongs to another session id (/clear, pid reuse), or whose session went idle or done-unseen without
 * a hook saying so (a deny or Esc typed in the terminal).
 */
export function reconcileAsks(
  asks: Pick<Asks, 'prune' | 'releaseSession' | 'releaseOtherSessions'>,
  store: Pick<Store, 'keys' | 'views' | 'entry'>,
): void {
  asks.prune(store.keys());
  for (const v of store.views()) {
    const e = store.entry(v.key);
    if (e) asks.releaseOtherSessions(v.key, e.sessionId);
    if (v.state === 'idle' || v.state === 'done-unseen') asks.releaseSession(v.key);
  }
}
