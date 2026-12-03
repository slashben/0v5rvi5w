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

/** WCAG 2 contrast ratio of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('contrast follows the WCAG formula', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
  expect(contrast('#777777', '#ffffff')).toBeGreaterThan(4.47);
  expect(contrast('#777777', '#ffffff')).toBeLessThan(4.49);
});

test('dark and light define every variable that green defines', () => {
  const { green, dark, light } = themeBlocks(css);
  const wanted = Object.keys(green).filter(k => k !== '--mono').sort();
  expect(Object.keys(dark).sort()).toEqual(wanted);
  expect(Object.keys(light).sort()).toEqual(wanted);
});

test('the themes have the agreed base colours', () => {
  const { dark, light } = themeBlocks(css);
  expect([dark['--bg'], dark['--bg-2'], dark['--fg'], dark['--text'], dark['--dim'], dark['--border']])
    .toEqual(['#161616', '#1f1f1f', '#e8e8e8', '#d6d6d6', '#8c8c8c', '#3a3a3a']);
  expect([light['--bg'], light['--bg-2'], light['--fg'], light['--text'], light['--dim'], light['--border']])
    .toEqual(['#ffffff', '#f4f4f1', '#1a1a1a', '#262626', '#6a6a6a', '#cfcfca']);
  expect([dark['--alert'], dark['--alert-bg'], light['--alert'], light['--alert-bg']]).toEqual(['#ffb000', '#2a1f00', '#9a5200', '#fff3d9']);
  expect(dark['--glow']).toBe('none');
  expect(light['--glow']).toBe('none');
});

test('the dark theme keeps the workspace colours of the green theme', () => {
  const { green, dark } = themeBlocks(css);
  for (let i = 0; i < 16; i++) expect(dark[`--ws-${i}`]).toBe(green[`--ws-${i}`]);
});

test('each light workspace colour has a contrast of 3:1 or more on both light backgrounds', () => {
  const { light } = themeBlocks(css);
  const ws = Array.from({ length: 16 }, (_, i) => light[`--ws-${i}`]);
  expect(new Set(ws).size).toBe(16);
  for (const c of ws) for (const bg of ['#ffffff', '#f4f4f1']) expect([c, bg, contrast(c, bg) >= 3]).toEqual([c, bg, true]);
});

test('each theme tells the browser its colour scheme', () => {
  expect(css).toMatch(/^:root\s*\{[^}]*color-scheme:\s*dark/m);
  expect(css).toMatch(/^:root\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/m);
  expect(css).toMatch(/^:root\[data-theme="light"\]\s*\{[^}]*color-scheme:\s*light/m);
});

test('your own messages have a left border and a tint from the theme', () => {
  const rule = /\.item\.user\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(rule).toMatch(/border-left:\s*3px solid var\(--fg\)/);
  expect(rule).toMatch(/background:\s*var\(--user-bg\)/);
  expect(rule).toMatch(/padding:\s*6px 10px/);
});

test('a disabled button is faded by the theme, and less on the light background', () => {
  expect(css).toMatch(/button:disabled\s*\{[^}]*opacity:\s*var\(--disabled-opacity\)/);
  const { green, dark, light } = themeBlocks(css);
  expect([green['--disabled-opacity'], dark['--disabled-opacity']]).toEqual(['0.4', '0.4']);
  expect(Number(light['--disabled-opacity'])).toBeGreaterThanOrEqual(0.55);
});
