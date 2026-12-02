import { marked, type Token, type Tokens } from 'marked';

/** Longest backtick span that is considered a file reference. */
export const MAX_SPAN = 300;
export const OUTSIDE_TITLE = "Outside this session's workspace";

const LINE = '(?::\\d+(?:[-:]\\d+)?|#L\\d+(?:-L?\\d+)?)?';
const HAS_EXTENSION = new RegExp(`\\.[A-Za-z0-9_+-]{1,10}${LINE}$`);
const isWeb = (s: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^mailto:/i.test(s);
/** Tells whether a name (without the `/`) is a slash command. */
export type IsCommand = (name: string) => boolean;
/** `/name` with nothing after it is a slash command when the list knows it, not a path at the root. */
export const isSlashCommand = (s: string, isCommand?: IsCommand): boolean => {
  const name = /^\/([\w:.-]+)$/.exec(s)?.[1];
  return name !== undefined && isCommand?.(name) === true;
};

/**
 * Whether a backtick span may name a file: no whitespace, not an address, and it has a `/` or ends in an
 * extension (with an optional line), and it is not a slash command. Only a candidate: the service decides
 * whether the file exists.
 */
export function isCandidate(span: string, isCommand?: IsCommand): boolean {
  if (!span || span.length > MAX_SPAN || /\s/.test(span) || isWeb(span) || isSlashCommand(span, isCommand)) return false;
  if (!/[A-Za-z0-9_]/.test(span)) return false;
  return span.includes('/') || HAS_EXTENSION.test(span) || /^\.[A-Za-z0-9_-]+$/.test(span);
}

/** The file references Claude wrote in a message: path-like code spans and links that are not web addresses. */
export function candidatesOf(markdown: string, isCommand?: IsCommand): string[] {
  if (!markdown.includes('`') && !markdown.includes('](')) return [];
  let tokens: Token[];
  try { tokens = marked.lexer(markdown, { gfm: true, breaks: true }); } catch { return []; }
  const out = new Set<string>();
  const walk = (list: Token[] | undefined): void => {
    for (const tok of list ?? []) {
      const t = tok as Tokens.Generic;
      if (t.type === 'code') continue;
      if (t.type === 'codespan') { if (isCandidate(t.text, isCommand)) out.add(t.text); continue; }
      if (t.type === 'link' && typeof t.href === 'string' && !isWeb(t.href) && t.href.length <= MAX_SPAN && !t.href.startsWith('#')
        && !isSlashCommand(t.href, isCommand)) out.add(t.href);
      if (t.type === 'list') for (const i of (t as Tokens.List).items) walk(i.tokens);
      else if (t.type === 'table') {
        const tb = t as Tokens.Table;
        for (const c of tb.header) walk(c.tokens);
        for (const r of tb.rows) for (const c of r) walk(c.tokens);
      } else walk(t.tokens);
    }
  };
  walk(tokens);
  return [...out];
}

const FILE_TOOLS: Record<string, string> = { Read: 'file_path', Edit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path' };

/**
 * The file a tool call works on: its name, and its path inside `cwd` when it is there. The service checks
 * the path again when the file is opened; this only decides whether the link is offered.
 */
export function toolFile(tool: { name: string; input: unknown }, cwd: string): { name: string; path?: string } | undefined {
  const field = FILE_TOOLS[tool.name];
  if (!field || !tool.input || typeof tool.input !== 'object') return undefined;
  const p = (tool.input as Record<string, unknown>)[field];
  if (typeof p !== 'string' || !p.startsWith('/')) return undefined;
  const name = p.slice(p.lastIndexOf('/') + 1);
  const base = cwd.replace(/\/+$/, '');
  if (!name || p === base) return undefined;
  const inside = p.startsWith(`${base}/`) && !p.split('/').some(s => s === '..' || s === '.');
  return inside ? { name, path: p.slice(base.length + 1) } : { name };
}
