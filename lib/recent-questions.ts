// The reader's own recent questions, kept in this browser only. The Flows screen offers them back so the Keeper
// can lay out a reading path that answers what the reader has actually been asking.
const KEY = 'fk-questions';
const LIMIT = 12;

export function recentQuestions(): string[] {
  try { const value = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(value) ? value.filter(v => typeof v === 'string').slice(0, LIMIT) : []; }
  catch { return []; }
}

export function rememberQuestion(text: string) {
  const question = text.trim().replace(/\s+/g, ' ');
  if (question.length < 8 || question.length > 300) return;
  try { localStorage.setItem(KEY, JSON.stringify([question, ...recentQuestions().filter(q => q.toLowerCase() !== question.toLowerCase())].slice(0, LIMIT))); }
  catch { /* Private storage can be unavailable. */ }
}
