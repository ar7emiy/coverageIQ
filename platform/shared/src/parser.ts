// ============================================================================
// Analysis markdown -> { coverage, flags }.
//
// A faithful TypeScript port of server/parseAnalysis.js (the POC parser). It
// must produce the same output for the same input — the test suite checks
// parity against the legacy parser on every sample analysis file. See
// docs/DATA_CONTRACTS.md for the format and its gotchas.
// ============================================================================
import type { CoverageEntry, CoverageStatus, Evidence, Flag, FlagStatus, ParsedAnalysis } from './contracts.js';

const STATUS_MAP: Record<string, FlagStatus> = {
  pass: 'pass',
  optimization: 'optimization',
  manual_review: 'manual-review',
  'manual review': 'manual-review',
};

const COVERAGE_STATUS_MAP: Record<string, CoverageStatus> = {
  present: 'present',
  not_present: 'not-present',
  'not present': 'not-present',
  manual_review: 'manual-review',
  'manual review': 'manual-review',
};

/** Value of the first single-line `Label: value` field, else undefined. */
function fieldValue(lines: string[], label: string): string | undefined {
  const re = new RegExp(`^${label}:\\s*(.*)$`, 'i');
  for (const line of lines) {
    const m = line.match(re);
    if (m) return m[1].trim();
  }
  return undefined;
}

/** `## ID — Name` -> { id, name }; id only when it looks like `AB-123`. */
export function parseHeading(headingLine: string): { id?: string; name: string } {
  const text = headingLine.replace(/^##\s*/, '').trim();
  const m = text.match(/^(.+?)\s+[—-]\s+(.+)$/);
  if (m && /^[A-Za-z]{2,6}-\d+$/.test(m[1].trim())) {
    return { id: m[1].trim(), name: m[2].trim() };
  }
  return { id: undefined, name: text };
}

function parseEvidence(lines: string[]): Evidence[] {
  const re = /^Evidence(?:\s*\(([^)]*)\))?:\s*(.*)$/i;
  const evidence: Evidence[] = [];
  for (const line of lines) {
    const m = line.match(re);
    if (m) {
      const e: Evidence = { quote: m[2].trim() };
      if (m[1]) e.label = m[1].trim();
      evidence.push(e);
    }
  }
  return evidence;
}

function parseCoverageSnapshot(bodyLines: string[]): CoverageEntry[] {
  const text = bodyLines.join('\n');
  const subsections = text.split(/\n(?=###\s)/g).map(s => s.trim()).filter(Boolean);
  return subsections.map(sub => {
    const lines = sub.split('\n').map(l => l.trim()).filter(Boolean);
    const module = lines[0].replace(/^###\s*/, '').trim();
    const statusKey = (fieldValue(lines, 'Status') || '').toLowerCase();
    const entry: CoverageEntry = { module, status: COVERAGE_STATUS_MAP[statusKey] || 'manual-review' };
    const limit = fieldValue(lines, 'Limit');
    const retention = fieldValue(lines, 'Retention');
    const premium = fieldValue(lines, 'Premium');
    const confidence = fieldValue(lines, 'Confidence');
    const evidence = parseEvidence(lines);
    if (limit) entry.limit = limit;
    if (retention) entry.retention = retention;
    if (premium) entry.premium = premium;
    if (confidence) entry.confidence = confidence;
    if (evidence.length) entry.evidence = evidence;
    return entry;
  });
}

function parseRuleSection(lines: string[]): Flag {
  const { id, name } = parseHeading(lines[0]);
  const statusKey = (fieldValue(lines, 'Status') || '').toLowerCase();
  const flag: Flag = { name, status: STATUS_MAP[statusKey] || 'manual-review' };
  if (id) flag.id = id;
  const confidence = fieldValue(lines, 'Confidence');
  const finding = fieldValue(lines, 'Finding');
  const recommendation = fieldValue(lines, 'Recommendation');
  const reasoning = fieldValue(lines, 'Reasoning');
  const evidence = parseEvidence(lines);
  if (confidence) flag.confidence = confidence;
  if (finding) flag.finding = finding;
  if (recommendation) flag.recommendation = recommendation;
  if (reasoning) flag.reasoning = reasoning;
  if (evidence.length) flag.evidence = evidence;
  return flag;
}

/** Parse a whole analysis file. Pure; never throws on odd input. */
export function parseAnalysisMarkdown(text: string): ParsedAnalysis {
  const sections = text.split(/\n(?=##\s)/g).map(s => s.trim()).filter(Boolean);
  const coverage: CoverageEntry[] = [];
  const flags: Flag[] = [];
  for (const section of sections) {
    const lines = section.split('\n').map(l => l.trim()).filter(Boolean);
    const { id } = parseHeading(lines[0]);
    if (id && id.toUpperCase() === 'RULE-000') {
      coverage.push(...parseCoverageSnapshot(lines.slice(1)));
      continue;
    }
    flags.push(parseRuleSection(lines));
  }
  return { coverage, flags };
}
