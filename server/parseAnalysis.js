// ============================================================================
// This is the ONLY place that knows the .md file's structure. server.js just
// calls parseAnalysisMarkdown(text) and forwards the result as JSON; the
// frontend just renders whatever object it receives. If the real skill
// output ever needs to diverge from this, update this file AND
// skills/AGENT_SYSTEM_INSTRUCTIONS.md together — they must stay in sync.
//
// Markdown convention — see skills/AGENT_SYSTEM_INSTRUCTIONS.md for the
// full spec and examples:
//
//   ## RULE-000 — Coverage Classification      <- always first, mandatory
//   ### Private Company D&O
//   Status: PRESENT | NOT_PRESENT | MANUAL_REVIEW
//   Confidence: High | Medium | Low
//   Limit: <amount>
//   Retention: <amount>
//   Premium: Coverage-Specific | Combined | Not Identified
//   Evidence: "<quoted document language>"          (repeatable)
//   ### Employment Practices Liability (EPLI)
//   ...same fields, always all four modules...
//
//   ## <Rule ID> — <Rule Name>                  <- one per eligible rule
//   Status: PASS | OPTIMIZATION | MANUAL_REVIEW
//   Confidence: High | Medium | Low
//   Finding: <one-line statement of what was identified — PASS/OPTIMIZATION>
//   Recommendation: <the ask — OPTIMIZATION only>
//   Evidence: "<quoted document language>"          (repeatable)
//   Evidence (<Label>): "<quoted document language>" (repeatable, labeled)
//   Reasoning: <why it matters, or why MANUAL_REVIEW>
//
// - The `## RULE-000 — Coverage Classification` section is detected by its
//   `RULE-000` heading ID and parsed into `coverage` (one entry per `###`
//   module subsection) instead of being treated as an ordinary rule.
// - "<Rule ID> — " in a heading is optional elsewhere; a heading with no ID
//   is fine for non-RULE-000 sections.
// - Evidence lines are repeatable (both at rule level and within a RULE-000
//   module subsection) and may each carry an optional "(Label)" to
//   disambiguate multiple citations.
// - Every field is a single logical line — the parser does not join
//   multi-line paragraph continuations.
// - See skills/rules/*.md for the rule definitions and
//   test_coverageIQ_data/output/004_Beacon_Robotics_DO_Renewal_analysis.md
//   for a worked example file.
//
// Return contract (must match what public/index.html expects):
//   {
//     coverage: [{ module: string, status: 'present' | 'not-present' | 'manual-review',
//                  limit?: string, retention?: string, premium?: string,
//                  confidence?: string, evidence?: [{ label?: string, quote: string }] }],
//     flags: [{ id?: string, name: string,
//               status: 'pass' | 'optimization' | 'manual-review',
//               confidence?: string, finding?: string, recommendation?: string,
//               reasoning?: string,
//               evidence?: [{ label?: string, quote: string }] }]
//   }
// ============================================================================

// ---------------------------------------------------------------------------
// Status vocabularies. The agent writes UPPER_SNAKE (PASS, NOT_PRESENT,
// MANUAL_REVIEW); keys are matched after lower-casing. The UI uses
// kebab-case. ANY value not listed (typo, missing field, new status) falls
// back to 'manual-review' at the call sites below — a deliberately safe
// default: an unreadable result is routed to a human, never shown as a PASS.
// ---------------------------------------------------------------------------

/** Rule (flag) outcome: PASS | OPTIMIZATION | MANUAL_REVIEW -> UI status. */
const STATUS_MAP = {
  'pass': 'pass',
  'optimization': 'optimization',
  'manual_review': 'manual-review',
  'manual review': 'manual-review',
};

/** RULE-000 module outcome: PRESENT | NOT_PRESENT | MANUAL_REVIEW -> UI status. */
const COVERAGE_STATUS_MAP = {
  'present': 'present',
  'not_present': 'not-present',
  'not present': 'not-present',
  'manual_review': 'manual-review',
  'manual review': 'manual-review',
};

/**
 * Value of the first line shaped `Label: value` (label matched
 * case-insensitively at the start of the line; value trimmed).
 * Single-line only — paragraph continuation lines are NOT joined.
 * `label` is interpolated into a RegExp, so pass plain words only (all call
 * sites use fixed constants such as 'Status' or 'Finding').
 * @param {string[]} lines  already-trimmed, non-empty lines of one section
 * @param {string} label
 * @returns {string|undefined} undefined when no such line exists
 */
function fieldValue(lines, label) {
  const re = new RegExp(`^${label}:\\s*(.*)$`, 'i');
  for (const line of lines) {
    const m = line.match(re);
    if (m) return m[1].trim();
  }
  return undefined;
}

/**
 * Splits a `## <ID> — <Name>` heading. The separator may be an em dash or a
 * hyphen with surrounding spaces. `id` is only returned when the text before
 * the separator looks like a rule ID (`DO-001`, `EPLI-003`, `RULE-000`:
 * 2–6 letters, a hyphen, digits). Otherwise the whole heading becomes the
 * name with `id: undefined` — and since the UI routes a rule to its column by
 * ID prefix, an ID-less rule parses fine but is never displayed in a column.
 * @param {string} headingLine  the section's first line (starts with `##`)
 * @returns {{id: (string|undefined), name: string}}
 */
function parseHeading(headingLine) {
  const text = headingLine.replace(/^##\s*/, '').trim();
  const m = text.match(/^(.+?)\s+[—-]\s+(.+)$/);
  if (m && /^[A-Za-z]{2,6}-\d+$/.test(m[1].trim())) {
    return { id: m[1].trim(), name: m[2].trim() };
  }
  return { id: undefined, name: text };
}

/**
 * Collects EVERY evidence line: `Evidence: "..."` or `Evidence (Label): "..."`.
 * `quote` is the remainder of the line verbatim — it still includes the
 * trailing `(Page n[, detail])` citation, which the frontend
 * (extractPageInfo in public/index.html) splits off later.
 * `label` is undefined (and so omitted from the JSON) when there is no
 * parenthesised label.
 * @param {string[]} lines
 * @returns {{label: (string|undefined), quote: string}[]}
 */
function parseEvidence(lines) {
  const re = /^Evidence(?:\s*\(([^)]*)\))?:\s*(.*)$/i;
  const evidence = [];
  for (const line of lines) {
    const m = line.match(re);
    if (m) evidence.push({ label: m[1] ? m[1].trim() : undefined, quote: m[2].trim() });
  }
  return evidence;
}

/**
 * Parses the body of the RULE-000 section into one coverage entry per
 * `### <Module>` subsection. The module name is the heading text verbatim.
 * Optional fields (limit, retention, premium, confidence, evidence) are only
 * set when present. ORDER MATTERS downstream: the UI maps entries
 * positionally to DO, EPLI, FI, CR, so the agent must always emit all four
 * modules in that order.
 * @param {string[]} bodyLines  lines after the `## RULE-000 — ...` heading
 * @returns {object[]} see the return contract at the top of this file
 */
function parseCoverageSnapshot(bodyLines) {
  const text = bodyLines.join('\n');
  const subsections = text.split(/\n(?=###\s)/g).map(s => s.trim()).filter(Boolean);

  return subsections.map(sub => {
    const lines = sub.split('\n').map(l => l.trim()).filter(Boolean);
    const module = lines[0].replace(/^###\s*/, '').trim();

    const statusKey = (fieldValue(lines, 'Status') || '').toLowerCase();
    const status = COVERAGE_STATUS_MAP[statusKey] || 'manual-review';

    const entry = { module, status };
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

/**
 * Parses one `## <ID> — <Name>` rule section into a flag
 * `{ id?, name, status, confidence?, finding?, recommendation?, reasoning?,
 * evidence? }`. Fields are optional because they depend on the outcome
 * (e.g. Recommendation exists only for OPTIMIZATION). Missing/unknown Status
 * becomes 'manual-review'.
 * @param {string[]} lines  all lines of the section; lines[0] is the heading
 * @returns {object}
 */
function parseRuleSection(lines) {
  const { id, name } = parseHeading(lines[0]);

  const statusKey = (fieldValue(lines, 'Status') || '').toLowerCase();
  const status = STATUS_MAP[statusKey] || 'manual-review';

  const flag = { name, status };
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

/**
 * PUBLIC ENTRY POINT. Parses a whole analysis .md file.
 *
 * Splits on lines beginning `## ` (a `### ` line does not split). The section
 * whose heading ID is RULE-000 feeds `coverage`; every other section becomes
 * one entry in `flags`, in file order. Pure function: no I/O, no throwing on
 * odd input (worst case you get manual-review flags).
 *
 * Gotcha: any text BEFORE the first `##` is treated as a section too and
 * surfaces as a bogus manual-review flag — the agent's instructions forbid
 * preamble for exactly this reason.
 *
 * @param {string} text  raw markdown
 * @returns {{coverage: object[], flags: object[]}}
 */
function parseAnalysisMarkdown(text) {
  const sections = text.split(/\n(?=##\s)/g).map(s => s.trim()).filter(Boolean);

  const coverage = [];
  const flags = [];

  sections.forEach(section => {
    const lines = section.split('\n').map(l => l.trim()).filter(Boolean);
    const { id } = parseHeading(lines[0]);

    if (id && id.toUpperCase() === 'RULE-000') {
      coverage.push(...parseCoverageSnapshot(lines.slice(1)));
      return;
    }

    flags.push(parseRuleSection(lines));
  });

  return { coverage, flags };
}

module.exports = { parseAnalysisMarkdown };

// ============================================================================
// SUPERSEDED — flat PASS/OPTIMIZATION/MANUAL_REVIEW schema with no RULE-000
// coverage classification, kept only for reference. No longer used now that
// the Coverage Snapshot (gatekeeping which rule families even run) is part
// of the output.
// ============================================================================
//
// function oldParseAnalysisMarkdown(text) {
//   const sections = text.split(/\n(?=##\s)/g).map(s => s.trim()).filter(Boolean);
//   return sections.map(section => {
//     const lines = section.split('\n').map(l => l.trim()).filter(Boolean);
//     return parseRuleSection(lines);
//   });
// }
//
// ============================================================================
// SUPERSEDED (earlier still) — original draft schema (met/not-met/review
// with original/replacement/explanation), kept only for reference.
// ============================================================================
//
// const OLD_STATUS_MAP = { 'met': 'met', 'not met': 'not-met', 'needs review': 'review' };
//
// function oldField(lines, label) {
//   const re = new RegExp(`^${label}:`, 'i');
//   const line = lines.find(l => re.test(l));
//   if (!line) return undefined;
//   return line.replace(re, '').trim().replace(/^"|"$/g, '');
// }
//
// function veryOldParseAnalysisMarkdown(text) {
//   const sections = text
//     .split(/\n(?=##\s)/g)
//     .map(s => s.trim())
//     .filter(Boolean);
//
//   return sections.map(section => {
//     const lines = section.split('\n').map(l => l.trim());
//     const name = lines[0].replace(/^##\s*/, '').trim();
//
//     const statusKey = (oldField(lines, 'Status') || '').toLowerCase();
//     const status = OLD_STATUS_MAP[statusKey] || 'review';
//
//     const flag = { name, status };
//     if (status !== 'met') {
//       const original = oldField(lines, 'Original');
//       const replacement = oldField(lines, 'Replacement');
//       const explanation = oldField(lines, 'Explanation');
//       if (original) flag.original = original;
//       if (replacement) flag.replacement = replacement;
//       if (explanation) flag.explanation = explanation;
//     }
//     return flag;
//   });
// }
