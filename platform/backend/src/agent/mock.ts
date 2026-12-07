// ============================================================================
// Offline "demo mode" provider — used when no Azure OpenAI / OpenAI endpoint
// is configured (LLM_PROVIDER=mock, or nothing set).
//
// It is NOT an analysis: it does keyword matching so the whole pipeline
// (upload -> extraction -> classification -> gating -> rules -> markdown ->
// viewer highlights) can be exercised end to end without credentials, in CI
// and in demos. Every rule result is MANUAL_REVIEW and says so, and the UI
// shows a demo-mode banner.
// ============================================================================
import { emptyUsage, type LlmProvider, type StructuredRequest, type Usage } from './llm.js';
import type { ClassificationResult, ModelEvidence, RuleResult } from './prompts.js';

const MODULE_PATTERNS: Record<string, RegExp> = {
  DO: /directors\s+(?:and|&)\s+officers|\bD\s*&\s*O\b|management liability/i,
  EPLI: /employment practices liability/i,
  FI: /fiduciary liability/i,
  CR: /commercial crime|employee theft|crime coverage|fidelity coverage/i,
};

const usage = (): Usage => ({ ...emptyUsage(), calls: 1 });

function pagesFrom(documentMessage: string): string[] {
  const pages: string[] = [];
  const re = /<<<PAGE (\d+)[^>]*>>>\n([\s\S]*?)\n<<<END PAGE \1>>>/g;
  for (const m of documentMessage.matchAll(re)) pages[Number(m[1]) - 1] = m[2];
  return Array.from(pages, p => p ?? '');
}

/** The sentence (verbatim, single-spaced) around the first match on any page. */
function findPassage(pages: string[], pattern: RegExp): { quote: string; page: number } | null {
  for (const [i, text] of pages.entries()) {
    const flat = text.replace(/\s+/g, ' ');
    const m = pattern.exec(flat);
    if (!m) continue;
    const sentenceStart = flat.lastIndexOf('. ', m.index);
    let start = Math.max(sentenceStart >= 0 ? sentenceStart + 2 : 0, m.index - 200);
    if (start === m.index - 200) start = flat.indexOf(' ', start) + 1; // don't start mid-word
    let end = flat.indexOf('. ', m.index + m[0].length);
    end = end < 0 ? Math.min(flat.length, m.index + 240) : Math.min(end + 1, m.index + 300);
    if (end < flat.length && flat[end - 1] !== '.') end = Math.max(flat.lastIndexOf(' ', end), m.index + m[0].length); // don't end mid-word
    return { quote: flat.slice(start, end).trim(), page: i + 1 };
  }
  return null;
}

/** Bullet terms from the skill's "Search concepts" section(s). */
function searchTerms(skillBody: string): string[] {
  const section = skillBody.match(/##\s+Search concepts[^\n]*\n([\s\S]*?)(?=\n##\s)/i)?.[1] ?? '';
  return section
    .split('\n')
    .filter(l => /^\s*-\s+/.test(l))
    .flatMap(l => l.replace(/^\s*-\s+/, '').split(/\s*\/\s*/))
    .map(t => t.replace(/[*_`"“”]/g, '').replace(/\(.*?\)/g, '').trim())
    .filter(t => t.length >= 4 && t.length <= 60 && !/materially|similar|equivalent/i.test(t));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const evidence = (quote: string, page: number | null, kind: ModelEvidence['kind'] = 'verbatim', label: string | null = null): ModelEvidence => ({
  kind, label, quote, page, location: null, note: null,
});

export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly model = 'demo-keyword-matcher';
  readonly demo = true;

  async structured<T>(req: StructuredRequest): Promise<{ data: T; usage: Usage }> {
    const pages = pagesFrom(req.userParts[0] ?? '');
    if (req.name === 'coverage_classification') {
      const result: ClassificationResult = {
        modules: Object.entries(MODULE_PATTERNS).map(([code, pattern]) => {
          const hit = findPassage(pages, pattern);
          return hit
            ? { module: code, evidence: [evidence(hit.quote, hit.page)], status: 'PRESENT', confidence: 'Low', limit: null, retention: null, premium: 'Not Identified' }
            : { module: code, evidence: [evidence('Demo mode: no keyword match for this coverage part in the document', null, 'observation')], status: 'NOT_PRESENT', confidence: 'Low', limit: null, retention: null, premium: null };
        }),
      };
      return { data: result as T, usage: usage() };
    }

    // rule_evaluation
    const task = req.userParts[1] ?? '';
    const terms = searchTerms(task);
    let hit: { quote: string; page: number } | null = null;
    for (const term of terms) {
      hit = findPassage(pages, new RegExp(escape(term).replace(/\s+/g, '\\s+'), 'i'));
      if (hit) break;
    }
    const result: RuleResult = {
      evidence: hit ? [evidence(hit.quote, hit.page, 'verbatim', 'Keyword Match')] : [],
      reasoning: hit
        ? 'Demo mode: no AI model is configured, so this rule was not evaluated. The passage shown is the first match for one of the rule\'s search terms.'
        : 'Demo mode: no AI model is configured, so this rule was not evaluated. None of the rule\'s search terms matched the document text.',
      status: 'MANUAL_REVIEW',
      confidence: 'Low',
      finding: null,
      recommendation: null,
    };
    return { data: result as T, usage: usage() };
  }

  async transcribePage(): Promise<{ text: string; usage: Usage }> {
    // No OCR without a vision model; the page stays unreadable.
    return { text: '', usage: usage() };
  }
}
