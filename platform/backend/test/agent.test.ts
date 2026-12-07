// Skills loading, evidence verification and pipeline behavior (gating,
// normalization, guards, failure handling) with a scripted provider — no
// network, no credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAnalysisMarkdown, renderAnalysisMarkdown } from '@coverageiq/shared';
import { loadSkills, splitSections } from '../src/agent/skills.js';
import { PageIndex, verifyEvidence } from '../src/agent/verify.js';
import { runAnalysis, mapLimit, formatEvidence } from '../src/agent/pipeline.js';
import { emptyUsage, LlmError, type LlmProvider, type StructuredRequest } from '../src/agent/llm.js';
import type { ClassificationResult, RuleResult } from '../src/agent/prompts.js';
import type { ExtractedDocument } from '../src/pdf/extract.js';
import { skillsDir } from './helpers.js';

const skills = await loadSkills(skillsDir);

test('loads every rule skill from the repo, unchanged, with IDs and families', () => {
  assert.equal(skills.classification.id, 'RULE-000');
  const ids = skills.rules.map(r => r.id);
  assert.deepEqual(ids.filter(i => i.startsWith('DO-')), ['DO-001', 'DO-002', 'DO-003', 'DO-004', 'DO-005', 'DO-006', 'DO-007', 'DO-008']);
  assert.deepEqual(ids.filter(i => i.startsWith('EPLI-')), ['EPLI-001', 'EPLI-002', 'EPLI-003', 'EPLI-004', 'EPLI-005']);
  assert.ok(skills.rules.every(r => r.body.length > 200 && r.name));
  // Copilot plumbing ("Your job": OneDrive folder, chat summary) is excluded; analysis guidance kept.
  assert.ok(!/Destination Folder ID/.test(skills.guidance.split('## Read policies')[1] ?? ''));
  assert.match(skills.guidance, /Read policies like an underwriter/);
  assert.match(skills.guidance, /Missing declarations/);
  assert.doesNotMatch(skills.guidance, /^## Your job/m);
});

test('section splitter ignores headings inside code fences', () => {
  const parts = splitSections('## A\ntext\n```\n## not a heading\n```\n## B\nmore');
  assert.deepEqual(parts.map(p => p.heading), ['A', 'B']);
});

const pages = [
  'DIRECTORS AND OFFICERS LIABILITY POLICY\nThe insurer shall pay the loss of each insured resulting from any claim first made.',
  'Exclusions\n3.4 which is directly or indirectly arising out of claims brought by or on behalf of any insured; provided, however, that this exclusion shall not apply to:\n3.4.4 any claim brought by a liquidator, receiver or administra-\ntive receiver.',
  'Pollution. The insurer shall not be liable for any claim arising out of the discharge of pollutants.',
];
const doc: ExtractedDocument = { pageCount: 3, pages, ocrPages: [], unreadablePages: [], warnings: [] };

test('evidence verification: verified, page-corrected, unverified, observation', () => {
  const index = new PageIndex(pages);
  const ev = (quote: string, page: number | null, kind: 'verbatim' | 'observation' = 'verbatim') => ({ kind, label: null, quote, page, location: null, note: null });
  const out = verifyEvidence(index, [
    ev('The insurer shall pay the loss of each insured', 1),
    ev('“any claim brought by a liquidator, receiver or administrative receiver”', 1), // wrong page + smart quotes + hyphenation
    ev('claims brought by or on behalf of any insured ... shall not apply to', 2), // ellipsis fragments
    ev('The insurer shall pay all antitrust claims in full', 1),
    ev('No crime coverage part appears', 2, 'observation'),
    ev('arising out of the discharge of pollutants', 2), // exists only on page 3
  ]);
  assert.deepEqual(out.map(o => o.outcome), ['verified', 'page-corrected', 'verified', 'unverified', 'not-applicable', 'page-corrected']);
  assert.equal(out[1].page, 2);
  assert.equal(out[5].page, 3);
  assert.deepEqual(formatEvidence({ ...out[3], label: 'Exclusion' }), { label: 'Unverified — Exclusion', quote: '"The insurer shall pay all antitrust claims in full" (Page 1)' });
  assert.deepEqual(formatEvidence({ ...out[4], location: 'Declarations (Item 4)' }), { quote: 'No crime coverage part appears. (Page 2, Declarations Item 4)' });
});

test('mapLimit keeps order and bounds concurrency', async () => {
  let active = 0, peak = 0;
  const out = await mapLimit([5, 1, 3, 2, 4], 2, async n => {
    active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, n));
    active--;
    return n * 10;
  });
  assert.deepEqual(out, [50, 10, 30, 20, 40]);
  assert.equal(peak, 2);
});

/** Provider that answers from scripts and records every request. */
function scripted(classify: ClassificationResult, rule: (id: string) => RuleResult | Error) {
  const calls: StructuredRequest[] = [];
  const provider: LlmProvider = {
    name: 'scripted', model: 'test', demo: false,
    async structured<T>(req: StructuredRequest) {
      calls.push(req);
      if (req.name === 'coverage_classification') return { data: classify as T, usage: { ...emptyUsage(), calls: 1, promptTokens: 100 } };
      const id = req.userParts[1].match(/<skill id="([^"]+)">/)![1];
      const r = rule(id);
      if (r instanceof Error) throw r;
      return { data: r as T, usage: { ...emptyUsage(), calls: 1, promptTokens: 100, cachedTokens: 80 } };
    },
    async transcribePage() { return { text: '', usage: emptyUsage() }; },
  };
  return { provider, calls };
}

const quote = (q: string, page: number) => ({ kind: 'verbatim' as const, label: null, quote: q, page, location: null, note: null });

const classification: ClassificationResult = {
  modules: [
    // Deliberately out of order and missing FI: the pipeline must restore order and fill the gap.
    { module: 'CR', evidence: [], status: 'NOT_PRESENT', confidence: 'High', limit: null, retention: null, premium: null },
    { module: 'DO', evidence: [quote('The insurer shall pay the loss of each insured', 1)], status: 'PRESENT', confidence: 'High', limit: '$1,000,000', retention: null, premium: 'Combined' },
    { module: 'EPLI', evidence: [], status: 'MANUAL_REVIEW', confidence: 'Low', limit: null, retention: null, premium: null },
  ],
};

test('pipeline: gating, module order, normalization, guards, failure isolation', async () => {
  const { provider, calls } = scripted(classification, id => {
    switch (id) {
      case 'DO-001': // recommendation on a PASS must be dropped
        return { evidence: [quote('The insurer shall pay the loss of each insured', 1)], reasoning: null, status: 'PASS', confidence: 'High', finding: 'Found.', recommendation: 'Should be removed', };
      case 'DO-002': // all quotes invented -> downgraded
        return { evidence: [quote('Bankruptcy trustee claims are fully covered', 2)], reasoning: 'Carve-back present.', status: 'PASS', confidence: 'High', finding: 'Carve-back found.', recommendation: null };
      case 'DO-003': // MANUAL_REVIEW keeps no finding
        return { evidence: [], reasoning: 'Endorsement missing.', status: 'MANUAL_REVIEW', confidence: 'Low', finding: 'should be dropped', recommendation: null };
      case 'DO-004':
        return new LlmError('HTTP 500: boom', 'api');
      default:
        return { evidence: [quote('"The insurer shall not be liable for any claim arising out of the discharge of pollutants." (Page 3)', 3)], reasoning: 'Gap.', status: 'OPTIMIZATION', confidence: 'Medium', finding: 'Exclusion present.', recommendation: 'Request removal.' };
    }
  });

  const result = await runAnalysis(doc, { provider, skills, concurrency: 3, maxDocumentChars: 1e6 });
  const { coverage, flags } = result.analysis;

  assert.deepEqual(coverage.map(c => [c.module, c.status]), [
    ['Private Company D&O', 'present'],
    ['Employment Practices Liability (EPLI)', 'manual-review'],
    ['Fiduciary Liability', 'manual-review'],
    ['Crime', 'not-present'],
  ]);
  assert.equal(coverage[0].limit, '$1,000,000');

  // Only DO-* ran (EPLI is MANUAL_REVIEW -> family gated off), in rule order.
  assert.deepEqual(flags.map(f => f.id), skills.rules.filter(r => r.family === 'DO').map(r => r.id));
  assert.equal(calls.length, 1 + flags.length);
  // Document goes first and is byte-identical across calls (prompt caching).
  assert.ok(calls.every(c => c.userParts[0] === calls[0].userParts[0] && c.system === calls[0].system));
  assert.match(calls[0].userParts[0], /<<<PAGE 2>>>/);

  const byId = Object.fromEntries(flags.map(f => [f.id, f]));
  assert.equal(byId['DO-001'].status, 'pass');
  assert.equal(byId['DO-001'].recommendation, undefined);
  assert.equal(byId['DO-002'].status, 'manual-review');
  assert.match(byId['DO-002'].reasoning!, /could be located in the document text, so the model's PASS result was not accepted/);
  assert.equal(byId['DO-002'].evidence![0].label, 'Unverified');
  assert.equal(byId['DO-003'].finding, undefined);
  assert.equal(byId['DO-004'].status, 'manual-review');
  assert.match(byId['DO-004'].reasoning!, /did not complete \(HTTP 500: boom\)/);
  assert.deepEqual(result.ruleErrors, [{ id: 'DO-004', error: 'HTTP 500: boom' }]);
  // Model added quote marks + citation inside the quote: cleaned, re-cited once.
  assert.equal(byId['DO-005'].evidence![0].quote, '"The insurer shall not be liable for any claim arising out of the discharge of pollutants." (Page 3)');
  assert.equal(byId['DO-005'].recommendation, 'Request removal.');

  assert.equal(result.usage.calls, flags.length); // DO-004 failed -> no usage
  assert.ok(result.verification.verified >= 3 && result.verification.unverified === 1);

  // The rendered file parses back to exactly the same analysis.
  assert.deepEqual(parseAnalysisMarkdown(renderAnalysisMarkdown(result.analysis)), result.analysis);
});

test('pipeline: a failed RULE-000 fails the job; oversized documents are rejected', async () => {
  const failing: LlmProvider = {
    name: 'x', model: 'x', demo: false,
    async structured() { throw new LlmError('HTTP 401: denied', 'api'); },
    async transcribePage() { return { text: '', usage: emptyUsage() }; },
  };
  await assert.rejects(runAnalysis(doc, { provider: failing, skills, concurrency: 1, maxDocumentChars: 1e6 }), /401/);
  await assert.rejects(runAnalysis(doc, { provider: failing, skills, concurrency: 1, maxDocumentChars: 50 }), /MAX_DOCUMENT_CHARS/);
});

test('pipeline: retries once on invalid JSON', async () => {
  let n = 0;
  const { provider } = scripted(classification, () => {
    n++;
    return n === 1 ? new LlmError('Response was not valid JSON', 'invalid-json') : { evidence: [], reasoning: 'x', status: 'MANUAL_REVIEW', confidence: 'Low', finding: null, recommendation: null };
  });
  const r = await runAnalysis(doc, { provider, skills, concurrency: 1, maxDocumentChars: 1e6 });
  assert.equal(r.ruleErrors.length, 0);
});

test('verification: a quote straddling a page break matches the page it starts on', () => {
  const index = new PageIndex(['... the insurer shall pay the loss of', 'each insured resulting from any claim', 'unrelated']);
  assert.equal(index.locate('the insurer shall pay the loss of each insured resulting', 1), 1);
  assert.equal(index.locate('the insurer shall pay the loss of each insured resulting', 3), 1);
  assert.equal(index.locate('nothing like this exists anywhere', 1), null);
});
