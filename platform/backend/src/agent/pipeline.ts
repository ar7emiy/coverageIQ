// ============================================================================
// The analysis agent — what the Copilot Studio agent did, as a deterministic
// pipeline the platform controls:
//
//   1. RULE-000 coverage classification (one structured call)
//   2. Gating: only rule families whose module is PRESENT are eligible
//   3. One structured call per eligible rule, run in parallel (bounded)
//   4. Evidence verification against the extracted text
//   5. Normalization to the field rules of AGENT_SYSTEM_INSTRUCTIONS.md
//   6. -> ParsedAnalysis, rendered to the markdown contract by the caller
//
// A rule that fails (API error after retries, refusal, truncated output) is
// recorded as MANUAL_REVIEW with the reason, so one bad call never loses the
// whole analysis. A failed RULE-000 fails the job (nothing can be gated).
// ============================================================================
import { MODULE_ORDER, type CoverageEntry, type CoverageStatus, type Evidence, type EvidenceVerification, type Flag, type FlagStatus, type ModuleCode, type ParsedAnalysis } from '@coverageiq/shared';
import { documentForPrompt, type ExtractedDocument } from '../pdf/extract.js';
import { addUsage, emptyUsage, LlmError, type LlmProvider, type Usage } from './llm.js';
import { classificationSchema, classificationTask, documentMessage, ruleSchema, ruleTask, systemPrompt, type ClassificationResult, type ModelEvidence, type RuleResult } from './prompts.js';
import { rulesForModules, type RuleSkill, type SkillSet } from './skills.js';
import { PageIndex, verifyEvidence, type VerifiedEvidence } from './verify.js';

export interface PipelineProgress {
  stage: 'classifying' | 'evaluating';
  message: string;
  done?: number;
  total?: number;
}

export interface PipelineOptions {
  provider: LlmProvider;
  skills: SkillSet;
  concurrency: number;
  maxDocumentChars: number;
  onProgress?: (p: PipelineProgress) => void;
}

export interface PipelineResult {
  analysis: ParsedAnalysis;
  usage: Usage;
  verification: EvidenceVerification;
  ruleErrors: { id: string; error: string }[];
}

export class DocumentTooLargeError extends Error {}

const COVERAGE_STATUS: Record<string, CoverageStatus> = { PRESENT: 'present', NOT_PRESENT: 'not-present', MANUAL_REVIEW: 'manual-review' };
const FLAG_STATUS: Record<string, FlagStatus> = { PASS: 'pass', OPTIMIZATION: 'optimization', MANUAL_REVIEW: 'manual-review' };

/** Runs `fn` over `items` with at most `limit` in flight; results keep input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Strip quotation marks and any page citation the model put inside the quote anyway. */
function cleanQuote(q: string): string {
  return q
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\((?:Pages?|p\.|pp\.)\s*[^)]*\)\s*$/i, '')
    .replace(/^["“”']+|["“”']+$/g, '')
    .trim();
}

/** Evidence object -> the contract's quote string: "…" (Page n, location) — note */
export function formatEvidence(e: VerifiedEvidence): Evidence {
  const text = e.kind === 'verbatim' ? `"${e.quote}"` : e.quote.replace(/[.\s]+$/, '') + '.';
  const where = `Page ${e.page ?? 'unknown'}${e.location ? `, ${e.location.replace(/[()]/g, '')}` : ''}`;
  const note = e.note ? ` — ${e.note}` : '';
  let label = e.label?.trim() || undefined;
  if (e.outcome === 'unverified') label = label ? `Unverified — ${label}` : 'Unverified';
  return { ...(label ? { label } : {}), quote: `${text} (${where})${note}` };
}

function normalizeEvidence(list: ModelEvidence[] | undefined): ModelEvidence[] {
  return (list ?? [])
    .map(e => ({ ...e, quote: cleanQuote(e.quote ?? ''), page: Number.isInteger(e.page) ? e.page : null }))
    .filter(e => e.quote.length > 0);
}

function tally(into: EvidenceVerification, list: VerifiedEvidence[]): void {
  for (const e of list) {
    if (e.outcome === 'verified') into.verified++;
    else if (e.outcome === 'page-corrected') into.pageCorrected++;
    else if (e.outcome === 'unverified') into.unverified++;
    else into.notApplicable++;
  }
}

const valueOrUndefined = (v: string | null | undefined) => (v && v.trim() && !/^(null|n\/a)$/i.test(v.trim()) ? v.trim() : undefined);

export function toCoverage(result: ClassificationResult, index: PageIndex, verification: EvidenceVerification): CoverageEntry[] {
  return MODULE_ORDER.map(({ code, name }) => {
    const m = result.modules?.find(x => x.module === code);
    if (!m) {
      return { module: name, status: 'manual-review', confidence: 'Low' } satisfies CoverageEntry;
    }
    const evidence = verifyEvidence(index, normalizeEvidence(m.evidence));
    tally(verification, evidence);
    const entry: CoverageEntry = { module: name, status: COVERAGE_STATUS[m.status] ?? 'manual-review' };
    if (valueOrUndefined(m.confidence)) entry.confidence = m.confidence;
    const limit = valueOrUndefined(m.limit);
    const retention = valueOrUndefined(m.retention);
    const premium = valueOrUndefined(m.premium);
    if (limit) entry.limit = limit;
    if (retention) entry.retention = retention;
    if (premium) entry.premium = premium;
    if (evidence.length) entry.evidence = evidence.map(formatEvidence);
    return entry;
  });
}

/** Apply the field rules and the unverified-evidence guard to one rule result. */
export function toFlag(rule: RuleSkill, result: RuleResult, index: PageIndex, verification: EvidenceVerification): Flag {
  const evidence = verifyEvidence(index, normalizeEvidence(result.evidence));
  tally(verification, evidence);

  let status: FlagStatus = FLAG_STATUS[result.status] ?? 'manual-review';
  let confidence = valueOrUndefined(result.confidence) ?? 'Low';
  let finding = valueOrUndefined(result.finding);
  let recommendation = valueOrUndefined(result.recommendation);
  let reasoning = valueOrUndefined(result.reasoning);

  // Guard: a definitive result whose quotes are ALL unlocatable is rejected.
  const verbatim = evidence.filter(e => e.kind === 'verbatim');
  const observations = evidence.filter(e => e.kind === 'observation');
  if (status !== 'manual-review' && verbatim.length > 0 && verbatim.every(e => e.outcome === 'unverified') && observations.length === 0) {
    reasoning = [
      `Automated check: none of the quoted evidence could be located in the document text, so the model's ${status.toUpperCase()} result was not accepted.`,
      finding ? `Model's finding: ${finding}` : '',
      reasoning ?? '',
    ].filter(Boolean).join(' ');
    status = 'manual-review';
    confidence = 'Low';
  }

  if (status === 'manual-review') {
    finding = undefined;
    recommendation = undefined;
    reasoning ??= 'The result could not be reliably determined from the document.';
  }
  if (status !== 'optimization') recommendation = undefined;

  const flag: Flag = { id: rule.id, name: rule.name, status, confidence };
  if (finding) flag.finding = finding;
  if (recommendation) flag.recommendation = recommendation;
  if (reasoning) flag.reasoning = reasoning;
  if (evidence.length) flag.evidence = evidence.map(formatEvidence);
  return flag;
}

function coverageSummary(coverage: CoverageEntry[]): string {
  return coverage
    .map(c => {
      const extra = [c.limit && `limit ${c.limit}`, c.retention && `retention ${c.retention}`].filter(Boolean).join('; ');
      return `- ${c.module}: ${c.status.toUpperCase().replace('-', '_')}${extra ? ` (${extra})` : ''}`;
    })
    .join('\n');
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    // One more attempt for output-shape problems; API errors were already
    // retried with backoff inside the SDK.
    if (err instanceof LlmError && (err.kind === 'invalid-json' || err.kind === 'truncated')) return fn();
    throw err;
  }
}

export async function runAnalysis(doc: ExtractedDocument, opts: PipelineOptions): Promise<PipelineResult> {
  const documentText = documentForPrompt(doc);
  if (documentText.length > opts.maxDocumentChars) {
    throw new DocumentTooLargeError(
      `The document text is ${documentText.length.toLocaleString('en-US')} characters; the limit is ${opts.maxDocumentChars.toLocaleString('en-US')} (MAX_DOCUMENT_CHARS). Raise it if your model deployment has a larger context window.`,
    );
  }
  const usage = emptyUsage();
  const verification: EvidenceVerification = { verified: 0, pageCorrected: 0, unverified: 0, notApplicable: 0 };
  const ruleErrors: { id: string; error: string }[] = [];
  const index = new PageIndex(doc.pages);
  const system = systemPrompt(opts.skills);
  const docMsg = documentMessage(documentText);

  // 1. RULE-000
  opts.onProgress?.({ stage: 'classifying', message: 'Classifying coverage (RULE-000)' });
  const classification = await withRetry(() =>
    opts.provider.structured<ClassificationResult>({
      name: 'coverage_classification',
      schema: classificationSchema as unknown as Record<string, unknown>,
      system,
      userParts: [docMsg, classificationTask(opts.skills)],
    }),
  );
  addUsage(usage, classification.usage);
  const coverage = toCoverage(classification.data, index, verification);

  // 2. Gating
  const present = new Set<ModuleCode>(
    MODULE_ORDER.filter((m, i) => coverage[i].status === 'present').map(m => m.code),
  );
  const rules = rulesForModules(opts.skills, present);

  // 3-5. Rules in parallel
  let done = 0;
  const report = () => opts.onProgress?.({ stage: 'evaluating', message: `Evaluating rules (${done}/${rules.length})`, done, total: rules.length });
  report();
  const summary = coverageSummary(coverage);
  const flags = await mapLimit(rules, opts.concurrency, async rule => {
    let flag: Flag;
    try {
      const r = await withRetry(() =>
        opts.provider.structured<RuleResult>({
          name: 'rule_evaluation',
          schema: ruleSchema as unknown as Record<string, unknown>,
          system,
          userParts: [docMsg, ruleTask(rule, summary)],
        }),
      );
      addUsage(usage, r.usage);
      flag = toFlag(rule, r.data, index, verification);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ruleErrors.push({ id: rule.id, error: message });
      flag = {
        id: rule.id,
        name: rule.name,
        status: 'manual-review',
        confidence: 'Low',
        reasoning: `Automated evaluation did not complete (${message}). Review this rule manually or re-run the analysis.`,
      };
    }
    done++;
    report();
    return flag;
  });

  return { analysis: { coverage, flags }, usage, verification, ruleErrors };
}
