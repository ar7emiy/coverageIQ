// ============================================================================
// { coverage, flags } -> analysis markdown.
//
// The inverse of parser.ts. The platform's agent produces structured JSON
// (validated by a JSON schema) and this renderer writes it out in EXACTLY the
// format the Copilot Studio agent used to write into OneDrive, so:
//   * the analysis file remains the durable, human-readable, diff-able record,
//   * files from either generation are interchangeable,
//   * parseAnalysisMarkdown(renderAnalysisMarkdown(x)) round-trips (tested).
//
// Every field is forced onto a single line because the parser reads
// single-line `Label: value` fields only (docs/DATA_CONTRACTS.md).
// ============================================================================
import type { CoverageEntry, CoverageStatus, Evidence, Flag, FlagStatus, ParsedAnalysis } from './contracts.js';

const FLAG_STATUS_TEXT: Record<FlagStatus, string> = {
  pass: 'PASS',
  optimization: 'OPTIMIZATION',
  'manual-review': 'MANUAL_REVIEW',
};

const COVERAGE_STATUS_TEXT: Record<CoverageStatus, string> = {
  present: 'PRESENT',
  'not-present': 'NOT_PRESENT',
  'manual-review': 'MANUAL_REVIEW',
};

/** Collapse newlines/tabs/runs of spaces so a value can't break the line-based format. */
export function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Labels must not contain ')' (the parser's label group is `[^)]*`) and must
 * not be empty; anything else would change how the line parses.
 */
function safeLabel(label: string | undefined): string | undefined {
  if (!label) return undefined;
  const cleaned = oneLine(label).replace(/[()]/g, '').trim();
  return cleaned || undefined;
}

function evidenceLines(evidence: Evidence[] | undefined): string[] {
  return (evidence ?? [])
    .filter(e => e.quote && e.quote.trim())
    .map(e => {
      const label = safeLabel(e.label);
      return `${label ? `Evidence (${label})` : 'Evidence'}: ${oneLine(e.quote)}`;
    });
}

function field(label: string, value: string | undefined): string[] {
  if (value === undefined) return [];
  const v = oneLine(value);
  return v ? [`${label}: ${v}`] : [];
}

function renderCoverage(entry: CoverageEntry): string {
  // A `##`/`###` at the start of a module name would re-section the file.
  const module = oneLine(entry.module).replace(/^#+\s*/, '');
  return [
    `### ${module}`,
    `Status: ${COVERAGE_STATUS_TEXT[entry.status]}`,
    ...field('Confidence', entry.confidence),
    ...field('Limit', entry.limit),
    ...field('Retention', entry.retention),
    ...field('Premium', entry.premium),
    ...evidenceLines(entry.evidence),
  ].join('\n');
}

function renderFlag(flag: Flag): string {
  const name = oneLine(flag.name).replace(/^#+\s*/, '');
  const heading = flag.id ? `## ${flag.id} — ${name}` : `## ${name}`;
  return [
    heading,
    `Status: ${FLAG_STATUS_TEXT[flag.status]}`,
    ...field('Confidence', flag.confidence),
    '',
    ...field('Finding', flag.finding),
    ...field('Recommendation', flag.recommendation),
    ...evidenceLines(flag.evidence),
    ...field('Reasoning', flag.reasoning),
  ].join('\n');
}

/**
 * Render a complete analysis file: RULE-000 snapshot first (when coverage is
 * non-empty), then one section per flag, no preamble (a preamble would parse
 * as a bogus flag).
 */
export function renderAnalysisMarkdown(analysis: ParsedAnalysis): string {
  const parts: string[] = [];
  if (analysis.coverage.length) {
    parts.push(['## RULE-000 — Coverage Classification', '', analysis.coverage.map(renderCoverage).join('\n\n')].join('\n'));
  }
  for (const flag of analysis.flags) parts.push(renderFlag(flag));
  return parts.join('\n\n') + '\n';
}
