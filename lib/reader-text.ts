// Pure helpers for the reader: where a quote sits in a page's text, how marks split a page into runs, and the
// notebook a reader can take away. Kept free of React so they are easy to reason about and to test.
import type { Annotation, MarkColor } from './types';

export const MARK_COLORS: { id: MarkColor; label: string }[] = [
  { id: 'amber', label: 'Amber' }, { id: 'green', label: 'Green' }, { id: 'rose', label: 'Rose' }, { id: 'blue', label: 'Blue' }, { id: 'violet', label: 'Violet' },
];

/** The span of `quote` in `text`: exact first, then ignoring differences in whitespace and soft hyphens. */
export function locate(text: string, quote: string, hint?: number | null): [number, number] | null {
  const q = quote.trim();
  if (!q || !text) return null;
  if (hint != null && text.slice(hint, hint + q.length) === q) return [hint, hint + q.length];
  const exact = text.indexOf(q);
  if (exact >= 0) return [exact, exact + q.length];
  const words = q.replace(/\u00ad/g, '').split(/\s+/).filter(Boolean).slice(0, 80);
  if (!words.length) return null;
  // A hyphen may be a line-break hyphen that the other copy of the text dropped, or kept with a space after it.
  const escape = (c: string) => c === '-' ? '(?:-\\s*)?' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(words.map(w => Array.from(w).map(escape).join('\u00ad?')).join('[\\s\u00ad-]+'), 'i');
  const found = pattern.exec(text);
  return found ? [found.index, found.index + found[0].length] : null;
}

/** Every place `term` appears in `text`, case-insensitively. */
export function occurrences(text: string, term: string, limit = 500): [number, number][] {
  const needle = term.trim().toLowerCase();
  if (needle.length < 2) return [];
  const haystack = text.toLowerCase(), found: [number, number][] = [];
  for (let at = haystack.indexOf(needle); at >= 0 && found.length < limit; at = haystack.indexOf(needle, at + needle.length)) found.push([at, at + needle.length]);
  return found;
}

export interface Span { start: number; end: number; mark?: Annotation; matched?: boolean; found?: boolean }

/** Cut the page into runs so overlapping highlights, the searched-for passage and find hits can all show at once. */
export function segments(length: number, marks: { annotation: Annotation; range: [number, number] }[], matched: [number, number] | null, found: [number, number][]): Span[] {
  const cuts = new Set([0, length]);
  for (const { range } of marks) { cuts.add(range[0]); cuts.add(range[1]); }
  if (matched) { cuts.add(matched[0]); cuts.add(matched[1]); }
  for (const [a, b] of found) { cuts.add(a); cuts.add(b); }
  const points = [...cuts].filter(n => n >= 0 && n <= length).sort((a, b) => a - b), spans: Span[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i], end = points[i + 1];
    if (end <= start) continue;
    // The most recently made mark wins where marks overlap.
    const mark = marks.filter(m => m.range[0] <= start && m.range[1] >= end).at(-1)?.annotation;
    spans.push({ start, end, mark, matched: !!matched && matched[0] <= start && matched[1] >= end, found: found.some(([a, b]) => a <= start && b >= end) });
  }
  return spans;
}

/** A plain Markdown notebook of everything the reader marked in one document, page by page. */
export function notebook(title: string, unit: string, annotations: Annotation[]): string {
  const lines = [`# Notes on ${title}`, '', `_Exported from Finder & Keeper on ${new Date().toLocaleDateString()}._`, ''];
  const pages = [...new Set(annotations.map(a => a.page_number))].sort((a, b) => a - b);
  for (const page of pages) {
    lines.push(`## ${unit[0].toUpperCase()}${unit.slice(1)} ${page}`, '');
    for (const a of annotations.filter(x => x.page_number === page)) {
      if (a.kind === 'bookmark') { lines.push('- Bookmarked', ''); continue; }
      if (a.quote) lines.push(...a.quote.split('\n').map(l => `> ${l}`), '');
      if (a.note) lines.push(a.note, '');
      if (a.image) lines.push(`_${a.image_source === 'ai' ? `Picture drawn from the prompt: “${a.image_prompt}”` : 'Picture attached in the reader'}._`, '');
    }
  }
  return lines.join('\n');
}

export const PICTURE_PROMPT = (quote: string, note: string, title: string) =>
  `A detailed illustration for a reader's notebook, inspired by this passage from “${title}”: “${quote.slice(0, 600)}”${note ? `. Reader's note: ${note.slice(0, 300)}` : ''}. No text or lettering in the image.`;
