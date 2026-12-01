import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ChangeStatus, DiffView, FileView } from '@0v5rvi5w/service/workspaces';
import { fetchDiff, fetchFile } from './api';
import { Diff } from './Diff';
import { highlightLines } from './highlight';
import { Markdown, type LinkState } from './Markdown';
import { navigate } from './route';

export interface ViewerProps {
  root: string; path: string; line?: number; endLine?: number; view?: 'diff';
  /** The file's git status when it has one. */
  changed?: ChangeStatus;
  /** The repository has a commit to diff against. */
  hasHead: boolean;
  refresh: number; onRefresh: () => void;
}

export const OUTSIDE_TITLE = "Outside this session's workspace";
const isMarkdown = (path: string): boolean => /\.(md|markdown)$/i.test(path);
const megabytes = (n: number): string => (n / 1_048_576).toFixed(1);

/** Where a relative link in the file at `from` leads, inside the workspace; 'outside' when it climbs out of it. */
export function linkTarget(from: string, href: string): { path: string; line?: number } | 'outside' | undefined {
  if (!href || href.startsWith('#') || href.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return undefined;
  const [rawPath, frag = ''] = href.split('#', 2);
  let rel: string;
  try { rel = decodeURIComponent(rawPath); } catch { return undefined; }
  const parts = from.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (parts.length === 0) return 'outside'; parts.pop(); } else parts.push(seg);
  }
  if (parts.length === 0) return undefined;
  const m = /^L(\d+)/.exec(frag);
  const line = m ? Number(m[1]) : 0;
  return { path: parts.join('/'), ...(line > 0 ? { line } : {}) };
}

type Loaded = { id: string; file?: FileView; diff?: DiffView };

/** One file of a workspace, read-only: its text, its rendered Markdown, or its diff against HEAD. */
export function Viewer({ root, path, line, endLine, view, changed, hasHead, refresh, onRefresh }: ViewerProps) {
  const diffOnly = changed === 'D';
  const canDiff = !!changed && changed !== '?' && hasHead;
  const mode: 'file' | 'diff' = view === 'diff' || diffOnly ? 'diff' : 'file';
  const id = `${root}\0${path}\0${mode}\0${refresh}`;
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  const [source, setSource] = useState(false);
  const data = loaded?.id.startsWith(`${root}\0${path}\0${mode}\0`) ? loaded : undefined;

  useEffect(() => {
    let live = true;
    const done = (l: Omit<Loaded, 'id'>) => { if (live) setLoaded({ id, ...l }); };
    if (mode === 'diff') void fetchDiff(root, path).then(diff => done({ diff }));
    else void fetchFile(root, path).then(file => done({ file }));
    return () => { live = false; };
  }, [id]);

  const md = isMarkdown(path) && mode === 'file';
  const rendered = md && !source && !line;
  const text = data?.file?.kind === 'text' ? data.file : undefined;
  const lines = useMemo(() => (text && !rendered ? highlightLines(text.text, path, text.size) : []), [text, rendered, path]);

  const marked = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (line && lines.length) marked.current?.scrollIntoView({ block: 'center' });
  }, [line, endLine, lines]);

  const go = (v: 'diff' | undefined) =>
    navigate({ tab: 'workspaces', root, path, ...(v ? { view: v } : line ? { line, ...(endLine ? { endLine } : {}) } : {}) }, { replace: true });
  const fileLink = (href: string): LinkState | undefined => {
    const t = linkTarget(path, href);
    if (t === undefined) return undefined;
    if (t === 'outside') return { state: 'disabled', title: OUTSIDE_TITLE };
    return { state: 'link', onClick: () => navigate({ tab: 'workspaces', root, ...t }) };
  };

  const last = endLine && line && endLine > line ? endLine : line;
  let body;
  if (!data) body = null;
  else if (data.diff) {
    body = 'diff' in data.diff
      ? <Diff diff={data.diff.diff} truncated={data.diff.truncated} />
      : <div class="viewer-empty">{data.diff.reason}</div>;
  } else if (data.file?.kind === 'binary') body = <div class="viewer-empty">Binary file, not shown</div>;
  else if (data.file?.kind === 'too-large') body = <div class="viewer-empty">{`File is too large to show (${megabytes(data.file.size)} MB)`}</div>;
  else if (data.file?.kind === 'error') body = <div class="viewer-empty">{data.file.reason}</div>;
  else if (text && rendered) body = <div class="viewer-md"><Markdown text={text.text} fileLink={fileLink} breaks={false} /></div>;
  else {
    body = (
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

  return (
    <div class="viewer">
      <header class="viewer-head">
        <span class="viewer-path" title={`${root}/${path}`}>{path}</span>
        <span class="viewer-actions">
          {canDiff && !diffOnly && (
            <span class="seg">
              <button aria-pressed={mode === 'file'} onClick={() => go(undefined)}>File</button>
              <button aria-pressed={mode === 'diff'} onClick={() => go('diff')}>Diff</button>
            </span>
          )}
          {md && (
            <span class="seg">
              <button aria-pressed={rendered} onClick={() => { setSource(false); if (line) navigate({ tab: 'workspaces', root, path }, { replace: true }); }}>Rendered</button>
              <button aria-pressed={!rendered} onClick={() => setSource(true)}>Source</button>
            </span>
          )}
          <button onClick={onRefresh}>Refresh</button>
        </span>
      </header>
      <div class="viewer-body">{body}</div>
    </div>
  );
}
