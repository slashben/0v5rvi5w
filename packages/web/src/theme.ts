/** The themes of theme.css, in the order the theme button steps through them. "green" is the default. */
export const THEMES = ['green', 'dark', 'light'] as const;
export type Theme = typeof THEMES[number];
/** Also read by the inline script in index.html, which applies the theme before the first paint. */
export const THEME_KEY = '0v5rvi5w.theme';

const isTheme = (v: unknown): v is Theme => (THEMES as readonly unknown[]).includes(v);

export function loadTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return isTheme(v) ? v : 'green';
  } catch { return 'green'; }
}

export function nextTheme(t: Theme): Theme {
  return THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];
}

export function setTheme(t: Theme): void {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch { /* storage unavailable: the theme lasts until reload */ }
}
