import { h, type ComponentChildren } from 'preact';
import { common, createLowlight } from 'lowlight';

/** Above either limit a file is shown without colours: highlighting it would stall the page. */
export const MAX_HIGHLIGHT_BYTES = 204_800;
export const MAX_HIGHLIGHT_LINES = 5000;

const lowlight = createLowlight(common);

const BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonl: 'json', css: 'css', scss: 'scss', less: 'less',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  md: 'markdown', markdown: 'markdown', py: 'python', rb: 'ruby', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp', php: 'php',
  sh: 'bash', bash: 'bash', zsh: 'bash', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini',
  sql: 'sql', lua: 'lua', pl: 'perl', r: 'r', diff: 'diff', patch: 'diff', graphql: 'graphql',
  m: 'objectivec', mm: 'objectivec', makefile: 'makefile', mk: 'makefile',
};
const BY_NAME: Record<string, string> = { makefile: 'makefile', gnumakefile: 'makefile', '.bashrc': 'bash', '.zshrc': 'bash', '.profile': 'bash' };

/** The highlighter's language for a file, by its name; undefined when it is shown plain. */
export function languageOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  const lang = BY_NAME[name] ?? (dot > 0 ? BY_EXT[name.slice(dot + 1)] : undefined);
  return lang && lowlight.registered(lang) ? lang : undefined;
}

/** A file's lines as shown: no `\r`, and a final newline does not make an extra empty line. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map(l => (l.endsWith('\r') ? l.slice(0, -1) : l));
}

interface Node { type: string; value?: string; properties?: { className?: unknown }; children?: Node[] }

/**
 * The file's lines as things to render. Highlighted lines are spans built from the highlighter's tree, so
 * nothing from the file is ever parsed as HTML; a token that spans lines is closed and reopened per line.
 */
export function highlightLines(text: string, path: string, size: number): ComponentChildren[] {
  const lines = splitLines(text);
  const lang = languageOf(path);
  if (!lang || size > MAX_HIGHLIGHT_BYTES || lines.length > MAX_HIGHLIGHT_LINES) return lines;
  let tree: Node;
  try { tree = lowlight.highlight(lang, lines.join('\n')) as unknown as Node; } catch { return lines; }
  const out: ComponentChildren[][] = [[]];
  const wrap = (s: string, classes: string[]): ComponentChildren =>
    classes.reduceRight<ComponentChildren>((child, c) => h('span', { class: c }, child), s);
  const walk = (n: Node, classes: string[]): void => {
    if (n.type === 'text') {
      const parts = (n.value ?? '').split('\n');
      parts.forEach((p, i) => {
        if (i > 0) out.push([]);
        if (p) out[out.length - 1].push(wrap(p, classes));
      });
      return;
    }
    const cn = n.properties?.className;
    const own = Array.isArray(cn) ? cn.filter((c): c is string => typeof c === 'string').join(' ') : '';
    for (const c of n.children ?? []) walk(c, own ? [...classes, own] : classes);
  };
  walk(tree, []);
  // The tree always yields as many lines as went in; fall back to plain text if it ever does not.
  return out.length === lines.length ? out : lines;
}
