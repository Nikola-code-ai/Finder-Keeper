// Kept apart from lib/theme.ts (a client module) so the server layout can read the string itself.
export const THEME_KEY = 'fk-theme';
/** Runs in <head> before paint so the page never flashes the wrong theme. With no stored choice the system decides. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('${THEME_KEY}');if(t!=='light'&&t!=='dark')t=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}`;
