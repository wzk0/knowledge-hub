/** Theme handling: system / light / dark, persisted to localStorage. */
export type ThemeChoice = 'system' | 'light' | 'dark';
type Resolved = 'light' | 'dark';

const KEY = 'kh.theme';
const listeners = new Set<(choice: ThemeChoice, resolved: Resolved) => void>();

export function storedTheme(): ThemeChoice {
  const value = localStorage.getItem(KEY);
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

function systemTheme(): Resolved {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolveTheme(choice: ThemeChoice): Resolved {
  return choice === 'system' ? systemTheme() : choice;
}

export function applyTheme(choice: ThemeChoice): Resolved {
  const resolved = resolveTheme(choice);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeChoice = choice;
  document.documentElement.style.colorScheme = resolved;
  for (const listener of listeners) listener(choice, resolved);
  window.dispatchEvent(new CustomEvent('kh:theme-applied', { detail: resolved }));
  return resolved;
}

export function setTheme(choice: ThemeChoice): void {
  localStorage.setItem(KEY, choice);
  applyTheme(choice);
}

export function onThemeChange(fn: (choice: ThemeChoice, resolved: Resolved) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function watchSystemTheme(): () => void {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => {
    if (storedTheme() === 'system') applyTheme('system');
  };
  media.addEventListener('change', handler);
  return () => media.removeEventListener('change', handler);
}
