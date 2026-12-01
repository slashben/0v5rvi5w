import type { ComponentChildren } from 'preact';
import { useMemo } from 'preact/hooks';
import { marked, type Token, type Tokens } from 'marked';

// Transcript text is untrusted. Markdown is parsed to tokens and rebuilt as elements, so nothing in
// it is ever handed to the browser as HTML: raw HTML in the source shows up as the text it is.

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, n: string) => ENTITIES[n]!);

/** Only links that cannot run script or reach local files; anything else is shown as plain text. */
export function safeHref(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.href : null;
  } catch {
    return null;
  }
}

/** What a caller makes of a link or code span that is not a web address: a link into the dashboard, a disabled one, or nothing. */
export type LinkState = { state: 'link'; onClick: () => void; title?: string } | { state: 'disabled'; title: string };
interface Ctx { fileLink?: (href: string) => LinkState | undefined; codeLink?: (span: string) => LinkState | undefined }

function local(s: LinkState, children: ComponentChildren) {
  if (s.state === 'disabled') return <span class="disabled-link" title={s.title}>{children}</span>;
  return <a href="#" class="file-link" title={s.title} onClick={e => { e.preventDefault(); s.onClick(); }}>{children}</a>;
}

function link(ctx: Ctx, href: string, title: string | null | undefined, children: ComponentChildren, raw: string) {
  const safe = safeHref(href);
  if (!safe) {
    const s = ctx.fileLink?.(href);
    return s ? local(s, children) : raw;
  }
  return <a href={safe} title={title ?? undefined} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function inline(ctx: Ctx, tokens: Token[] | undefined): ComponentChildren {
  return (tokens ?? []).map(tok => {
    const t = tok as Tokens.Generic;
    switch (t.type) {
      case 'strong': return <strong>{inline(ctx, t.tokens)}</strong>;
      case 'em': return <em>{inline(ctx, t.tokens)}</em>;
      case 'del': return <del>{inline(ctx, t.tokens)}</del>;
      case 'codespan': {
        const s = ctx.codeLink?.(t.text);
        return s ? local(s, <code>{t.text}</code>) : <code>{t.text}</code>;
      }
      case 'br': return <br />;
      case 'link': return link(ctx, t.href, t.title, inline(ctx, t.tokens), t.raw);
      // Images are not fetched: loading them would call out to whatever host the transcript names.
      case 'image': return link(ctx, t.href, t.title, t.text || t.href, t.raw);
      case 'escape': return t.text;
      case 'html': return t.raw;
      case 'text': return t.tokens ? inline(ctx, t.tokens) : decode(t.text);
      default: return t.raw;
    }
  });
}

function cell(ctx: Ctx, c: Tokens.TableCell, head: boolean) {
  const style = c.align ? { textAlign: c.align } : undefined;
  return head ? <th style={style}>{inline(ctx, c.tokens)}</th> : <td style={style}>{inline(ctx, c.tokens)}</td>;
}

function blocks(ctx: Ctx, tokens: Token[]): ComponentChildren {
  return tokens.map(tok => {
    const t = tok as Tokens.Generic;
    switch (t.type) {
      case 'space': return null;
      case 'heading': {
        const H = `h${Math.min(6, Math.max(1, t.depth))}` as 'h1';
        return <H>{inline(ctx, t.tokens)}</H>;
      }
      case 'paragraph': return <p>{inline(ctx, t.tokens)}</p>;
      case 'text': return t.tokens ? inline(ctx, t.tokens) : decode(t.text);
      case 'code': return <pre><code>{t.text}</code></pre>;
      case 'blockquote': return <blockquote>{blocks(ctx, t.tokens ?? [])}</blockquote>;
      case 'hr': return <hr />;
      case 'list': {
        const l = t as Tokens.List;
        const items = l.items.map(i => (
          <li class={i.task ? 'task' : undefined}>
            {i.task && <input type="checkbox" checked={!!i.checked} disabled />}
            {blocks(ctx, i.tokens.filter(x => x.type !== 'checkbox'))}
          </li>
        ));
        return l.ordered ? <ol start={typeof l.start === 'number' ? l.start : undefined}>{items}</ol> : <ul>{items}</ul>;
      }
      case 'table': {
        const tb = t as Tokens.Table;
        return (
          <div class="md-table">
            <table>
              <thead><tr>{tb.header.map(c => cell(ctx, c, true))}</tr></thead>
              <tbody>{tb.rows.map(r => <tr>{r.map(c => cell(ctx, c, false))}</tr>)}</tbody>
            </table>
          </div>
        );
      }
      case 'html': return <p>{t.raw.trim()}</p>;
      default: return t.raw;
    }
  });
}

export interface MarkdownProps {
  text: string;
  /** Asked for every link that is not http, https or mailto. */
  fileLink?: Ctx['fileLink'];
  /** Asked for every inline code span (never for a fenced block). */
  codeLink?: Ctx['codeLink'];
  /** A single newline is a line break (chat text). Off for a Markdown file, where it is not. */
  breaks?: boolean;
}

export function Markdown({ text, fileLink, codeLink, breaks = true }: MarkdownProps) {
  const tokens = useMemo(() => {
    try {
      return marked.lexer(text, { gfm: true, breaks });
    } catch {
      return null;
    }
  }, [text, breaks]);
  if (!tokens) return <div class="text">{text}</div>;
  return <div class="text md">{blocks({ fileLink, codeLink }, tokens)}</div>;
}
