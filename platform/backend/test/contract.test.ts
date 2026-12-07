// Contract tests: the TypeScript parser must match the POC parser
// (server/parseAnalysis.js) on every sample analysis file, and render -> parse
// must round-trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAnalysisMarkdown, renderAnalysisMarkdown, extractPageInfo, withPage } from '@coverageiq/shared';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const outputDir = path.join(repoRoot, 'test_coverageIQ_data/output');
const legacy = createRequire(import.meta.url)(path.join(repoRoot, 'server/parseAnalysis.js'));
const samples = readdirSync(outputDir).filter(f => f.endsWith('_analysis.md'));

test('there are sample analyses to compare against', () => {
  assert.ok(samples.length >= 5);
});

for (const file of samples) {
  const text = readFileSync(path.join(outputDir, file), 'utf8');

  test(`parser parity with POC: ${file}`, () => {
    // JSON round-trip drops the legacy parser's `label: undefined` keys,
    // exactly as the HTTP layer does.
    const expected = JSON.parse(JSON.stringify(legacy.parseAnalysisMarkdown(text)));
    assert.deepEqual(parseAnalysisMarkdown(text), expected);
  });

  test(`render -> parse round-trip: ${file}`, () => {
    const parsed = parseAnalysisMarkdown(text);
    const again = parseAnalysisMarkdown(renderAnalysisMarkdown(parsed));
    assert.deepEqual(again, parsed);
  });
}

test('renderer keeps multi-line values on one line and strips heading injection', () => {
  const md = renderAnalysisMarkdown({
    coverage: [],
    flags: [{ id: 'DO-001', name: '## Evil\nname', status: 'optimization', finding: 'line one\nline two', reasoning: 'a\n\n## DO-999 — Fake', evidence: [{ label: 'x)y', quote: '"q"\n(Page 3)' }] }],
  });
  const parsed = parseAnalysisMarkdown(md);
  assert.equal(parsed.flags.length, 1);
  assert.equal(parsed.flags[0].finding, 'line one line two');
  assert.equal(parsed.flags[0].reasoning, 'a ## DO-999 — Fake');
  assert.deepEqual(parsed.flags[0].evidence, [{ label: 'xy', quote: '"q" (Page 3)' }]);
});

test('citation helpers', () => {
  assert.deepEqual(extractPageInfo('"Abc" (Page 11, General Provision 5.3)'), { text: 'Abc', page: 11, pages: '11', detail: 'General Provision 5.3', citation: 'Page 11, General Provision 5.3' });
  assert.equal(extractPageInfo('"Abc" (Pages 8-10)').page, 8);
  assert.equal(extractPageInfo('"Abc" (Page unknown)').page, null);
  assert.equal(extractPageInfo('"Abc" (Page 1) — no other coverage part').page, 1);
  assert.equal(extractPageInfo('no citation').page, null);
  assert.equal(withPage('"Abc" (Page 11, Section 5) — note', 4), '"Abc" (Page 4, Section 5) — note');
  assert.equal(withPage('"Abc"', 2), '"Abc" (Page 2)');
});
