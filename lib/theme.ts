'use client';

// Light and dark. The choice lives on <html data-theme> (set before first paint by the script in app/layout.tsx)
// and in localStorage; with no stored choice the system preference decides.
import { useCallback, useEffect, useState } from 'react';

import { THEME_KEY } from './theme-script';

export type Theme = 'light' | 'dark';

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>('dark');
  useEffect(() => { setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'); }, []);
  const toggle = useCallback(() => {
    const next: Theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next; setTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch { /* The choice still holds for this visit. */ }
  }, []);
  return [theme, toggle];
}
