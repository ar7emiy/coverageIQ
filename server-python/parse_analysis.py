# Python port of server/parseAnalysis.js — must stay in sync with that file
# and skills/AGENT_SYSTEM_INSTRUCTIONS.md. Same markdown convention, same
# return contract (as a dict instead of a JS object):
#
#   {
#     'coverage': [{ 'module': str, 'status': 'present'|'not-present'|'manual-review',
#                    'limit'?: str, 'retention'?: str, 'premium'?: str,
#                    'confidence'?: str, 'evidence'?: [{'label'?: str, 'quote': str}] }],
#     'flags': [{ 'id'?: str, 'name': str, 'status': 'pass'|'optimization'|'manual-review',
#                 'confidence'?: str, 'finding'?: str, 'recommendation'?: str,
#                 'reasoning'?: str, 'evidence'?: [{'label'?: str, 'quote': str}] }]
#   }
#
# See server/parseAnalysis.js's header comment for the full markdown spec.
#
# This module is pure (no I/O) and is the ONLY Python code that understands
# the analysis markdown's structure. Statuses are written by the agent in
# UPPER_SNAKE (PASS, NOT_PRESENT, ...) and matched here after lower-casing;
# anything unrecognised or missing falls back to 'manual-review' — a
# deliberately safe default that routes an unreadable result to a human
# instead of showing a PASS. Full format/contract: docs/DATA_CONTRACTS.md.
import re

# Rule (flag) outcome: PASS | OPTIMIZATION | MANUAL_REVIEW -> UI status.
STATUS_MAP = {
    'pass': 'pass',
    'optimization': 'optimization',
    'manual_review': 'manual-review',
    'manual review': 'manual-review',
}

# RULE-000 module outcome: PRESENT | NOT_PRESENT | MANUAL_REVIEW -> UI status.
COVERAGE_STATUS_MAP = {
    'present': 'present',
    'not_present': 'not-present',
    'not present': 'not-present',
    'manual_review': 'manual-review',
    'manual review': 'manual-review',
}

# `Evidence: "..."` or `Evidence (Label): "..."` — group 1 = label (optional),
# group 2 = the quote text (which still ends with its "(Page n)" citation).
EVIDENCE_RE = re.compile(r'^Evidence(?:\s*\(([^)]*)\))?:\s*(.*)$', re.IGNORECASE)


def field_value(lines, label):
    """Value of the first `Label: value` line (case-insensitive, trimmed), else None.

    Single-line only: paragraph continuation lines are NOT joined.
    """
    pattern = re.compile(rf'^{re.escape(label)}:\s*(.*)$', re.IGNORECASE)
    for line in lines:
        m = pattern.match(line)
        if m:
            return m.group(1).strip()
    return None


def parse_heading(heading_line):
    """Split a `## <ID> — <Name>` heading into (id, name).

    The separator may be an em dash or a hyphen with surrounding spaces. The ID
    is only returned when the text before the separator looks like a rule ID
    (`DO-001`, `EPLI-003`, `RULE-000`: 2-6 letters, hyphen, digits); otherwise
    the whole heading is the name and id is None. The UI routes a rule to its
    column by ID prefix, so an ID-less rule parses but is never displayed.
    """
    text = re.sub(r'^##\s*', '', heading_line).strip()
    m = re.match(r'^(.+?)\s+[—-]\s+(.+)$', text)
    if m and re.match(r'^[A-Za-z]{2,6}-\d+$', m.group(1).strip()):
        return m.group(1).strip(), m.group(2).strip()
    return None, text


def parse_evidence(lines):
    """Collect EVERY evidence line as {'quote': ...} or {'label': ..., 'quote': ...}.

    `quote` keeps its trailing `(Page n[, detail])` citation; the frontend
    (extractPageInfo in public/index.html) splits that off later.
    """
    # Omit the 'label' key entirely when there's no label — matches Node's
    # JSON.stringify, which drops object properties whose value is
    # undefined, so the two servers' JSON responses are identical.
    evidence = []
    for line in lines:
        m = EVIDENCE_RE.match(line)
        if not m:
            continue
        quote = m.group(2).strip()
        label = m.group(1).strip() if m.group(1) else None
        evidence.append({'label': label, 'quote': quote} if label else {'quote': quote})
    return evidence


def parse_coverage_snapshot(body_lines):
    """Parse the RULE-000 body into one coverage entry per `### <Module>`.

    Optional fields (limit, retention, premium, confidence, evidence) are only
    set when present. ORDER MATTERS downstream: the UI maps entries
    positionally to DO, EPLI, FI, CR, so the agent must always emit all four
    modules in that order.
    """
    text = '\n'.join(body_lines)
    subsections = [s.strip() for s in re.split(r'\n(?=###\s)', text) if s.strip()]

    result = []
    for sub in subsections:
        lines = [l.strip() for l in sub.split('\n') if l.strip()]
        module = re.sub(r'^###\s*', '', lines[0]).strip()

        status_key = (field_value(lines, 'Status') or '').lower()
        status = COVERAGE_STATUS_MAP.get(status_key, 'manual-review')

        entry = {'module': module, 'status': status}
        limit = field_value(lines, 'Limit')
        retention = field_value(lines, 'Retention')
        premium = field_value(lines, 'Premium')
        confidence = field_value(lines, 'Confidence')
        evidence = parse_evidence(lines)

        if limit: entry['limit'] = limit
        if retention: entry['retention'] = retention
        if premium: entry['premium'] = premium
        if confidence: entry['confidence'] = confidence
        if evidence: entry['evidence'] = evidence

        result.append(entry)
    return result


def parse_rule_section(lines):
    """Parse one `## <ID> — <Name>` section into a flag dict.

    Keys: id?, name, status, confidence?, finding?, recommendation?,
    reasoning?, evidence?. Optional fields depend on the outcome (e.g.
    Recommendation exists only for OPTIMIZATION). Missing/unknown Status
    becomes 'manual-review'. lines[0] is the heading line.
    """
    rule_id, name = parse_heading(lines[0])

    status_key = (field_value(lines, 'Status') or '').lower()
    status = STATUS_MAP.get(status_key, 'manual-review')

    flag = {'name': name, 'status': status}
    if rule_id:
        flag['id'] = rule_id

    confidence = field_value(lines, 'Confidence')
    finding = field_value(lines, 'Finding')
    recommendation = field_value(lines, 'Recommendation')
    reasoning = field_value(lines, 'Reasoning')
    evidence = parse_evidence(lines)

    if confidence: flag['confidence'] = confidence
    if finding: flag['finding'] = finding
    if recommendation: flag['recommendation'] = recommendation
    if reasoning: flag['reasoning'] = reasoning
    if evidence: flag['evidence'] = evidence

    return flag


def parse_analysis_markdown(text):
    """PUBLIC ENTRY POINT: parse a whole analysis .md into {'coverage', 'flags'}.

    Splits on lines beginning `## ` (a `### ` line does not split). The section
    whose heading ID is RULE-000 feeds `coverage`; every other section becomes
    one entry in `flags`, in file order. Pure and non-throwing on odd input.

    Gotcha: any text BEFORE the first `##` is treated as a section too and
    surfaces as a bogus manual-review flag — the agent's instructions forbid
    preamble for exactly this reason.
    """
    sections = [s.strip() for s in re.split(r'\n(?=##\s)', text) if s.strip()]

    coverage = []
    flags = []

    for section in sections:
        lines = [l.strip() for l in section.split('\n') if l.strip()]
        rule_id, _ = parse_heading(lines[0])

        if rule_id and rule_id.upper() == 'RULE-000':
            coverage.extend(parse_coverage_snapshot(lines[1:]))
            continue

        flags.append(parse_rule_section(lines))

    return {'coverage': coverage, 'flags': flags}
