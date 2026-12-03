// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEME_KEY, loadTheme, nextTheme, setTheme } from './theme';

// The test environment has no working localStorage (the page code treats that as "storage unavailable"), so the tests bring one.
function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear() };
}
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); delete document.documentElement.dataset.theme; });

test('loadTheme gives green for a missing, unknown or inherited-name value', () => {
  expect(loadTheme()).toBe('green');
  for (const v of ['', 'blue', '__proto__', 'constructor', 'DARK']) { localStorage.setItem(THEME_KEY, v); expect(loadTheme()).toBe('green'); }
  localStorage.setItem(THEME_KEY, 'light');
  expect(loadTheme()).toBe('light');
});

test('loadTheme gives green when storage throws', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); } });
  expect(loadTheme()).toBe('green');
});

test('nextTheme steps green, dark, light and back', () => {
  expect([nextTheme('green'), nextTheme('dark'), nextTheme('light')]).toEqual(['dark', 'light', 'green']);
});

test('setTheme sets the attribute and stores the name', () => {
  setTheme('dark');
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(localStorage.getItem(THEME_KEY)).toBe('dark');
});

test('setTheme still sets the attribute when storage throws', () => {
  vi.stubGlobal('localStorage', { setItem: () => { throw new Error('denied'); } });
  expect(() => setTheme('light')).not.toThrow();
  expect(document.documentElement.dataset.theme).toBe('light');
});

// The inline script of index.html, run against fakes: it may use only `localStorage` and `document`.
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
function run(storage: { getItem: (k: string) => string | null }): string | undefined {
  const doc = { documentElement: { dataset: {} as Record<string, string> } };
  new Function('localStorage', 'document', inline[0])(storage, doc);
  return doc.documentElement.dataset.theme;
}

test('index.html has one inline script, in the head, that reads the theme key', () => {
  expect(inline.length).toBe(1);
  expect(html.indexOf(inline[0])).toBeLessThan(html.indexOf('</head>'));
  const asked: string[] = [];
  run({ getItem: k => { asked.push(k); return null; } });
  expect(asked).toEqual([THEME_KEY]);
});

test('the inline script applies a stored theme before the page renders', () => {
  expect(run({ getItem: () => 'light' })).toBe('light');
  expect(run({ getItem: () => 'dark' })).toBe('dark');
});

test('the inline script leaves the page green for no, unknown or failing storage', () => {
  expect(run({ getItem: () => null })).toBeUndefined();
  expect(run({ getItem: () => 'green' })).toBeUndefined();
  expect(run({ getItem: () => '__proto__' })).toBeUndefined();
  expect(run({ getItem: () => { throw new Error('denied'); } })).toBeUndefined();
});
