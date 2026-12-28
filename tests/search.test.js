// Unit tests for the search ranking in themes/uber-style/assets/js/search.js.
// Run with: node --test tests/search.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = path.join(__dirname, '../themes/uber-style/assets/js/search.js');

// search.js is a browser script that attaches itself to `window`.
const window = {};
vm.runInNewContext(fs.readFileSync(SOURCE, 'utf8'), { window, document: {}, console });
const { search } = window.BlogSearch;

function post(fields) {
  return {
    title: '', url: '/', desc: '', date: '2026-01-01', tags: [], cats: ['all'],
    read: '', w: 0, series: [], body: '', ...fields,
  };
}

function part(series, n, fields) {
  return post({ title: `${series} part ${n}`, series: [series], w: n, ...fields });
}

const titles = (hits) => Array.from(hits, (h) => h.doc.title);
const parts = (hits, series) =>
  Array.from(hits).filter((h) => h.doc.series[0] === series).map((h) => h.doc.w);

// The /search/?q=pstack bug: every title names the series, but only some parts
// repeat the word in their tags, description and body.
function unevenSeries() {
  const strong = { tags: ['pstack'], desc: 'about pstack', body: 'pstack '.repeat(8) };
  return [12, 3, 20, 1, 4, 17, 2, 10].map((n) =>
    part('pstack-deep-dive', n, [3, 4, 12, 17].includes(n) ? {} : strong));
}

test('a series named by the query is listed in part order despite uneven scores', () => {
  const hits = search('pstack', unevenSeries());
  const scores = Array.from(hits, (h) => h.score);
  // Guard the fixture: the spread must be too wide for the score-based rule.
  assert.ok(Math.min(...scores) < Math.max(...scores) * 0.85);
  assert.deepEqual(parts(hits, 'pstack-deep-dive'), [1, 2, 3, 4, 10, 12, 17, 20]);
});

test('part order survives the result limit used by the header search modal', () => {
  const hits = search('pstack', unevenSeries(), { limit: 3 });
  assert.deepEqual(parts(hits, 'pstack-deep-dive'), [1, 2, 3]);
  assert.equal(hits.total, 8);
});

test('a two-part series is ordered too', () => {
  const index = [
    part('kafka-notes', 2, { tags: ['kafka'], body: 'kafka kafka kafka' }),
    part('kafka-notes', 1),
  ];
  assert.deepEqual(parts(search('kafka', index), 'kafka-notes'), [1, 2]);
});

test('the series slug names a part whose own title does not', () => {
  const index = [
    part('kafka-notes', 2, { title: 'Kafka consumers', tags: ['kafka'], desc: 'kafka' }),
    part('kafka-notes', 1, { title: 'Getting started' }),
  ];
  assert.deepEqual(parts(search('kafka', index), 'kafka-notes'), [1, 2]);
});

test('a tag filter lists each series in part order', () => {
  const index = [
    part('guide', 9, { title: 'RAG RAG in depth', tags: ['RAG'], desc: 'rag' }),
    part('guide', 4, { title: 'System design', tags: ['RAG'] }),
    part('guide', 14, { title: 'Memory', tags: ['RAG'] }),
    part('guide', 1, { title: 'Untagged' }),
  ];
  assert.deepEqual(parts(search('tag:"RAG"', index), 'guide'), [4, 9, 14]);
});

test('part number wins over date inside a series', () => {
  const index = [
    part('kafka-notes', 1, { date: '2026-03-03' }),
    part('kafka-notes', 2, { date: '2026-03-01' }),
    part('kafka-notes', 3, { date: '2026-03-02' }),
  ];
  assert.deepEqual(parts(search('kafka', index), 'kafka-notes'), [1, 2, 3]);
});

test('equally relevant series are not interleaved with each other or with single posts', () => {
  const index = [
    part('kafka-b', 2), part('kafka-a', 2), part('kafka-b', 1), part('kafka-a', 1),
    part('kafka-a', 3, { date: '2026-01-09' }),
    post({ title: 'kafka single', date: '2026-01-05' }),
  ];
  assert.deepEqual(titles(search('kafka', index)), [
    'kafka-a part 1', 'kafka-a part 2', 'kafka-a part 3',
    'kafka-b part 1', 'kafka-b part 2',
    'kafka single',
  ]);
});

test('a standout part keeps its rank over earlier parts that barely match', () => {
  const index = [
    part('rag-series', 1, { title: 'RAG intro', body: 'evaluation' }),
    part('rag-series', 2, { title: 'RAG chunking', body: 'evaluation' }),
    part('rag-series', 5, { title: 'RAG evaluation', body: 'evaluation' }),
  ];
  assert.deepEqual(parts(search('rag evaluation', index), 'rag-series'), [5, 1, 2]);
});

test('explicit date sorts still sort by date', () => {
  const index = [
    part('kafka-notes', 1, { date: '2026-03-02' }),
    part('kafka-notes', 2, { date: '2026-03-01' }),
    part('kafka-notes', 3, { date: '2026-03-03' }),
  ];
  assert.deepEqual(parts(search('kafka', index, { sort: 'oldest' }), 'kafka-notes'), [2, 1, 3]);
  assert.deepEqual(parts(search('kafka', index, { sort: 'newest' }), 'kafka-notes'), [3, 1, 2]);
});
