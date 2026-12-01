import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';

/** A file's lines with their numbers. Lines `line`..`last` are marked and the first is scrolled to the middle. */
export function CodeRows({ lines, line, last }: { lines: ComponentChildren[]; line?: number; last?: number }) {
  const marked = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (line && lines.length) marked.current?.scrollIntoView({ block: 'center' });
  }, [line, last, lines]);
  return (
    <div class="code">
      {lines.map((l, i) => {
        const n = i + 1;
        const on = !!line && n >= line && n <= (last ?? line);
        return (
          <div class={`code-row${on ? ' marked' : ''}`} key={n} ref={n === line ? marked : undefined}>
            <span class="ln">{n}</span>
            <span class="lc">{l}</span>
          </div>
        );
      })}
    </div>
  );
}
