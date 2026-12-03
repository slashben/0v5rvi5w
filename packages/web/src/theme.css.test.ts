import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');

const BLOCKS = { green: ':root', dark: ':root[data-theme="dark"]', light: ':root[data-theme="light"]' } as const;
type Name = keyof typeof BLOCKS;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A theme block starts at the beginning of a line, so `:root` does not match inside another selector.
const blockRe = (sel: string) => new RegExp(`^${esc(sel)}\\s*\\{([^}]*)\\}`, 'm');

/** The custom properties of each theme block; a missing block gives {}. */
function themeBlocks(text: string): Record<Name, Record<string, string>> {
  const out = { green: {}, dark: {}, light: {} } as Record<Name, Record<string, string>>;
  for (const name of Object.keys(BLOCKS) as Name[]) {
    const body = blockRe(BLOCKS[name]).exec(text)?.[1] ?? '';
    for (const m of body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[name][m[1]] = m[2].trim();
  }
  return out;
}

/** The stylesheet without the three theme blocks. */
function outsideBlocks(text: string): string {
  let rest = text;
  for (const sel of Object.values(BLOCKS)) rest = rest.replace(blockRe(sel), '');
  return rest;
}

const COLOUR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;

test('no colour is written outside the theme blocks', () => {
  const lines = outsideBlocks(css).split('\n').filter(l => COLOUR.test(l));
  expect(lines).toEqual([]);
});

test('the green theme keeps today\'s values', () => {
  const g = themeBlocks(css).green;
  expect(g['--bg']).toBe('#050805');
  expect(g['--fg']).toBe('#33ff66');
  expect(g['--text']).toBe('#c8ffd6');
  expect(g['--strong']).toBe('#fff');
  expect(g['--glow']).toBe('0 0 6px rgba(51, 255, 102, .5)');
  expect(g['--link']).toBe('#00e5ff');
  expect(g['--diff-del-fg']).toBe('#ff9a9a');
  expect(g['--hl-keyword']).toBe('#7fd4ff');
});
