import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Resolved } from '@0v5rvi5w/service/workspaces';
import { resolveFiles } from './api';
import { candidatesOf, isSlashCommand, type IsCommand } from './links';

/** What the service said about a candidate; undefined while it has not answered. */
export type LinkLookup = (candidate: string) => Resolved | undefined;

const BATCH = 50;
/** Answers per session. They outlive the panel, so reopening it shows the links at once. */
const answers = new Map<string, Map<string, Resolved>>();
const asked = new Map<string, Set<string>>();
const of = <T,>(m: Map<string, T>, key: string, make: () => T): T => {
  let v = m.get(key);
  if (!v) { v = make(); m.set(key, v); }
  return v;
};

/** For tests. */
export function resetFileLinks(): void { answers.clear(); asked.clear(); }

/**
 * Asks the service which file references in these texts are real files of the session's workspace.
 * An answer is always filed under the session it was asked for, whichever panel is open when it arrives.
 */
export function useFileLinks(sessionKey: string, texts: string[], isCommand?: IsCommand): LinkLookup {
  const [, bump] = useState(0);
  const perText = useRef(new Map<string, string[]>());
  const candidates = useMemo(() => {
    const all = new Set<string>();
    for (const t of texts) {
      let c = perText.current.get(t);
      if (!c) { c = candidatesOf(t); perText.current.set(t, c); }
      for (const x of c) all.add(x);
    }
    return [...all].filter(x => !isSlashCommand(x, isCommand));
  }, [texts.join('\0'), isCommand]);

  useEffect(() => {
    let live = true;
    const known = of(answers, sessionKey, () => new Map());
    const pending = of(asked, sessionKey, () => new Set());
    const todo = candidates.filter(c => !known.has(c) && !pending.has(c));
    for (let i = 0; i < todo.length; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      for (const c of batch) pending.add(c);
      void resolveFiles(sessionKey, batch).then(results => {
        batch.forEach((c, k) => { known.set(c, results[k] ?? null); pending.delete(c); });
        if (live) bump(n => n + 1);
      });
    }
    return () => { live = false; };
  }, [sessionKey, candidates]);

  // What was not a file may be one by the time the panel is opened again.
  useEffect(() => () => {
    const known = answers.get(sessionKey);
    if (known) for (const [c, r] of known) if (r === null) known.delete(c);
  }, [sessionKey]);

  return c => answers.get(sessionKey)?.get(c);
}
