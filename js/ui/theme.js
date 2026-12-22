/**
 * Theme Toggle Module
 * Light/dark mode with localStorage persistence and system preference detection.
 */

const STORAGE_KEY = 'loadpulse-theme';

/** Get the initial theme: stored preference, else system preference. */
export function getInitialTheme() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch { /* localStorage unavailable */ }
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

/** Apply a theme to the document. */
export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch { /* ignore */ }
}

/** Toggle between light and dark. Returns the new theme. */
export function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'light' ? 'dark' : 'light';
  applyTheme(next);
  return next;
}

/** Wire up the theme toggle button. Re-renders charts on change via callback. */
export function initTheme(onThemeChange) {
  const btn = document.getElementById('theme-toggle');
  if (!btn) return;
  applyTheme(getInitialTheme());
  btn.addEventListener('click', () => {
    const next = toggleTheme();
    if (typeof onThemeChange === 'function') onThemeChange(next);
  });
}
