import assert from 'node:assert/strict';
import { test } from 'node:test';
import { locate, notebook, occurrences, segments } from '../lib/reader-text.ts';

const page = 'We study the power of cross-attention in the Transformer. Machine transla- tion works, and so does translation.';

test('a quote is found exactly, by its saved offset, or across differences in spacing and line-break hyphens', () => {
  assert.deepEqual(locate(page, 'cross-attention in the'), [22, 44]);
  assert.deepEqual(locate(page, 'the', 41), [41, 44]);
  assert.deepEqual(locate(page, 'power  of\ncross-attention'), [13, 37]);
  assert.deepEqual(locate(page, 'Machine transla-tion works'), [58, 85]);
  assert.equal(locate(page, 'nowhere in this page'), null);
  assert.equal(locate(page, '(odd) [chars]?'), null);
});

test('find lists every place a term appears, ignoring case', () => {
  assert.deepEqual(occurrences(page, 'THE'), [[9, 12], [41, 44]]);
  assert.deepEqual(occurrences(page, 'x'), []);
});

test('overlapping marks, the searched passage and find hits split the page into runs, newest mark on top', () => {
  const older = { id: 'a', color: 'green' }, newer = { id: 'b', color: 'rose' };
  const runs = segments(20, [{ annotation: older, range: [0, 10] }, { annotation: newer, range: [5, 15] }], [12, 18], [[2, 4]]);
  assert.deepEqual(runs.map(r => [r.start, r.end, r.mark?.id, r.matched, r.found]), [
    [0, 2, 'a', false, false], [2, 4, 'a', false, true], [4, 5, 'a', false, false], [5, 10, 'b', false, false],
    [10, 12, 'b', false, false], [12, 15, 'b', true, false], [15, 18, undefined, true, false], [18, 20, undefined, false, false],
  ]);
});

test('the notebook export groups marks by page with quotes, notes and pictures', () => {
  const md = notebook('Ferns', 'page', [
    { page_number: 2, kind: 'highlight', quote: 'spores drift', note: 'Wind!', image: true, image_source: 'ai', image_prompt: 'spores in wind' },
    { page_number: 1, kind: 'bookmark', quote: '', note: '', image: false },
  ]);
  assert.match(md, /^# Notes on Ferns/);
  assert.ok(md.indexOf('## Page 1') < md.indexOf('## Page 2'));
  assert.match(md, /> spores drift\n\nWind!\n\n_Picture drawn from the prompt: “spores in wind”._/);
});
