export type DiffLine = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; oldNo?: number; newNo?: number };

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Lines of one file's unified diff. The file header is dropped. Inside a hunk the header's counts decide
 * what is content, so a removed line that itself starts with "-- " is not taken for a header.
 */
export function parseDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0, newNo = 0, oldLeft = 0, newLeft = 0;
  let sawHunk = false;
  for (const raw of diff.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (oldLeft > 0 || newLeft > 0) {
      const c = line[0];
      if (c === '+' && newLeft > 0) { out.push({ kind: 'add', text: line.slice(1), newNo: newNo++ }); newLeft--; continue; }
      if (c === '-' && oldLeft > 0) { out.push({ kind: 'del', text: line.slice(1), oldNo: oldNo++ }); oldLeft--; continue; }
      if (c === '\\') { out.push({ kind: 'note', text: line.slice(1).trim() }); continue; }
      if (oldLeft > 0 && newLeft > 0 && (c === ' ' || line === '')) {
        out.push({ kind: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ }); oldLeft--; newLeft--; continue;
      }
      oldLeft = 0; newLeft = 0; // malformed: fall through and look for the next hunk
    }
    const m = HUNK.exec(line);
    if (m) {
      sawHunk = true;
      oldNo = Number(m[1]); oldLeft = m[2] === undefined ? 1 : Number(m[2]);
      newNo = Number(m[3]); newLeft = m[4] === undefined ? 1 : Number(m[4]);
      out.push({ kind: 'hunk', text: line });
    } else if (line[0] === '\\' && sawHunk) {
      out.push({ kind: 'note', text: line.slice(1).trim() });
    }
  }
  if (!sawHunk) return [{ kind: 'note', text: /^Binary files /m.test(diff) ? 'Binary file, not shown' : 'No changes against HEAD' }];
  return out;
}

const SIGN = { add: '+', del: '-', ctx: ' ', hunk: '', note: '' } as const;

/** A unified diff against HEAD, drawn as text rows. */
export function Diff({ diff, truncated }: { diff: string; truncated: boolean }) {
  const lines = parseDiff(diff);
  return (
    <div class="code diff">
      {lines.map((l, i) => (
        <div class={`diff-row ${l.kind}`} key={i}>
          {l.kind === 'hunk' || l.kind === 'note'
            ? <span class="diff-wide">{l.text}</span>
            : <>
                <span class="ln">{l.oldNo ?? ''}</span>
                <span class="ln">{l.newNo ?? ''}</span>
                <span class="sign">{SIGN[l.kind]}</span>
                <span class="lc">{l.text}</span>
              </>}
        </div>
      ))}
      {truncated && <div class="diff-row note"><span class="diff-wide">Diff is too large; the rest is not shown.</span></div>}
    </div>
  );
}
