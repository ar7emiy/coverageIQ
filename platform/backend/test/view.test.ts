// UI view-model helpers (shared/src/sections.ts, highlight.ts). The fuzzy
// highlight functions are checked against the POC's own implementations,
// extracted from public/index.html at test time, so the Angular viewer
// highlights exactly what the POC highlighted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { collectSections, countByStatus, findBestWordMatch, flagsForModule, normalizeForMatch, parseAnalysisMarkdown, wordsToLineRects } from '@coverageiq/shared';
import { repoRoot } from './helpers.js';

const html = readFileSync(path.join(repoRoot, 'public/index.html'), 'utf8');
function pocFunction(name: string): string {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `POC function ${name} not found`);
  let depth = 0;
  for (let i = html.indexOf('{', start); i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const poc = new Function(
  ['normalizeForMatch', 'wordOverlapScore', 'findBestWordMatch', 'wordsToLineRects'].map(pocFunction).join('\n') +
    '\nreturn { normalizeForMatch, findBestWordMatch, wordsToLineRects };',
)() as { normalizeForMatch: (s: string) => string; findBestWordMatch: (w: unknown[], q: string) => unknown[] | null; wordsToLineRects: (w: unknown[]) => unknown[] };

const samples = readdirSync(path.join(repoRoot, 'test_coverageIQ_data/output')).map(f =>
  parseAnalysisMarkdown(readFileSync(path.join(repoRoot, 'test_coverageIQ_data/output', f), 'utf8')),
);

test('highlight matching is identical to the POC', () => {
  // Synthetic "page": the words of every quote of a sample, shuffled into lines.
  const analysis = samples[samples.length - 1];
  const quotes = analysis.flags.flatMap(f => (f.evidence ?? []).map(e => e.quote));
  const words = quotes.join(' filler text here ').split(/\s+/).map((text, i) => ({ text, x0: (i % 12) * 40, x1: (i % 12) * 40 + 35, y0: Math.floor(i / 12) * 14, y1: Math.floor(i / 12) * 14 + 10 }));
  for (const q of quotes.slice(0, 12)) {
    assert.equal(normalizeForMatch(q), poc.normalizeForMatch(q));
    const ours = findBestWordMatch(words.slice(0, 400), q.slice(0, 160));
    assert.deepEqual(ours, poc.findBestWordMatch(words.slice(0, 400), q.slice(0, 160)));
    if (ours) assert.deepEqual(wordsToLineRects(ours), poc.wordsToLineRects(ours));
  }
  assert.equal(findBestWordMatch(words, 'completely unrelated sentence about gardening tools'), null);
});

test('evidence sections de-duplicate shared passages and keep every citing rule', () => {
  const model = collectSections({
    coverage: [{ module: 'Private Company D&O', status: 'present', evidence: [{ quote: '"Shared passage text" (Page 3, Declarations)' }] }],
    flags: [
      { id: 'DO-001', name: 'A', status: 'pass', evidence: [{ quote: '"Shared  passage text" (Page 3)' }, { label: 'X', quote: '"Other" (Pages 8-10)' }] },
      { id: 'DO-002', name: 'B', status: 'optimization', evidence: [{ quote: '"shared passage text" (Page 3)' }, { quote: 'No citation at all' }] },
    ],
  });
  assert.equal(model.sections.length, 3);
  const shared = model.sections[0];
  assert.equal(shared.matchPage, 3);
  assert.deepEqual(shared.rules.map(r => r.key), [null, 'flag0', 'flag1']);
  assert.equal(model.sectionIdBySourceKey['flag1-0'], shared.id);
  assert.equal(model.sections[1].page, '8-10');
  assert.equal(model.sections[1].matchPage, 8);
  assert.equal(model.sections[2].page, 'unknown');
  assert.equal(model.sections[2].matchPage, null);
});

test('module grouping is attention-first and keeps original indexes', () => {
  const flags = samples[samples.length - 1].flags;
  const doFlags = flagsForModule(flags, 'DO');
  assert.ok(doFlags.length > 0);
  const order = { optimization: 0, 'manual-review': 1, pass: 2 } as const;
  for (let i = 1; i < doFlags.length; i++) assert.ok(order[doFlags[i - 1].flag.status] <= order[doFlags[i].flag.status]);
  assert.ok(doFlags.every(({ flag, index }) => flags[index] === flag));
  const c = countByStatus(flags);
  assert.equal(c.pass + c.optimization + c['manual-review'], flags.length);
});
