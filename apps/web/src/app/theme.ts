import { useSyncExternalStore } from 'react';

/**
 * Colour theme: light, dark or follow the system. The preference is a harmless display
 * setting, so it is remembered in localStorage on this device (never financial data).
 */
export type ThemePreference = 'light' | 'dark' | 'system';
const KEY = 'billing.theme';
const listeners = new Set<() => void>();

export function readThemePreference(): ThemePreference {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

const systemDark = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;

/** Applies the theme class to <html>; call before the first render to avoid a flash. */
export function applyTheme(pref: ThemePreference = readThemePreference()): void {
  const dark = pref === 'dark' || (pref === 'system' && systemDark());
  document.documentElement.classList.toggle('dark', dark);
}

export function setThemePreference(pref: ThemePreference): void {
  try {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    // storage unavailable: still apply for this page
  }
  applyTheme(pref);
  for (const l of listeners) l();
}

/** Follows system changes while the preference is "system". */
export function watchSystemTheme(): void {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (readThemePreference() === 'system') applyTheme('system');
  });
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    readThemePreference,
    () => 'system',
  );
}
