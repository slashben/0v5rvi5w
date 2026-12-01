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

function link(href: string, title: string | null | undefined, children: ComponentChildren, raw: string) {
  const safe = safeHref(href);
  if (!safe) return raw;
  return <a href={safe} title={title ?? undefined} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function inline(tokens: Token[] | undefined): ComponentChildren {
  return (tokens ?? []).map(tok => {
    const t = tok as Tokens.Generic;
    switch (t.type) {
      case 'strong': return <strong>{inline(t.tokens)}</strong>;
      case 'em': return <em>{inline(t.tokens)}</em>;
      case 'del': return <del>{inline(t.tokens)}</del>;
      case 'codespan': return <code>{t.text}</code>;
      case 'br': return <br />;
      case 'link': return link(t.href, t.title, inline(t.tokens), t.raw);
      // Images are not fetched: loading them would call out to whatever host the transcript names.
      case 'image': return link(t.href, t.title, t.text || t.href, t.raw);
      case 'escape': return t.text;
      case 'html': return t.raw;
      case 'text': return t.tokens ? inline(t.tokens) : decode(t.text);
      default: return t.raw;
    }
  });
}

function cell(c: Tokens.TableCell, head: boolean) {
  const style = c.align ? { textAlign: c.align } : undefined;
  return head ? <th style={style}>{inline(c.tokens)}</th> : <td style={style}>{inline(c.tokens)}</td>;
}

function blocks(tokens: Token[]): ComponentChildren {
  return tokens.map(tok => {
    const t = tok as Tokens.Generic;
    switch (t.type) {
      case 'space': return null;
      case 'heading': {
        const H = `h${Math.min(6, Math.max(1, t.depth))}` as 'h1';
        return <H>{inline(t.tokens)}</H>;
      }
      case 'paragraph': return <p>{inline(t.tokens)}</p>;
      case 'text': return t.tokens ? inline(t.tokens) : decode(t.text);
      case 'code': return <pre><code>{t.text}</code></pre>;
      case 'blockquote': return <blockquote>{blocks(t.tokens ?? [])}</blockquote>;
      case 'hr': return <hr />;
      case 'list': {
        const l = t as Tokens.List;
        const items = l.items.map(i => (
          <li class={i.task ? 'task' : undefined}>
            {i.task && <input type="checkbox" checked={!!i.checked} disabled />}
            {blocks(i.tokens.filter(x => x.type !== 'checkbox'))}
          </li>
        ));
        return l.ordered ? <ol start={typeof l.start === 'number' ? l.start : undefined}>{items}</ol> : <ul>{items}</ul>;
      }
      case 'table': {
        const tb = t as Tokens.Table;
        return (
          <div class="md-table">
            <table>
              <thead><tr>{tb.header.map(c => cell(c, true))}</tr></thead>
              <tbody>{tb.rows.map(r => <tr>{r.map(c => cell(c, false))}</tr>)}</tbody>
            </table>
          </div>
        );
      }
      case 'html': return <p>{t.raw.trim()}</p>;
      default: return t.raw;
    }
  });
}

export function Markdown({ text }: { text: string }) {
  const tokens = useMemo(() => {
    try {
      return marked.lexer(text, { gfm: true, breaks: true });
    } catch {
      return null;
    }
  }, [text]);
  if (!tokens) return <div class="text">{text}</div>;
  return <div class="text md">{blocks(tokens)}</div>;
}
