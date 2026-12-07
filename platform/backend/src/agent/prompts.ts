// ============================================================================
// Prompts and JSON schemas for the analysis agent.
//
// The Copilot Studio agent wrote markdown directly. Here the model returns
// JSON constrained by a strict JSON schema (structured outputs), and the
// platform renders the markdown contract itself (shared/src/renderer.ts).
// That removes a whole class of formatting failures (missing modules,
// preamble text, multi-line fields, wrong status words) while keeping the
// skill files — the actual rule logic — unchanged.
//
// Property ORDER in the schemas is deliberate: models generate fields in
// schema order, so evidence and reasoning come BEFORE the status decision.
// ============================================================================
import { MODULE_ORDER } from '@coverageiq/shared';
import type { RuleSkill, SkillSet } from './skills.js';

const nullableString = (description: string) => ({ type: ['string', 'null'], description });
const confidence = { type: 'string', enum: ['High', 'Medium', 'Low'] };

const evidenceSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'label', 'quote', 'page', 'location', 'note'],
  properties: {
    kind: {
      type: 'string',
      enum: ['verbatim', 'observation'],
      description: 'verbatim = text copied exactly from the document; observation = your own short statement about an absence or the document structure.',
    },
    label: nullableString('Short role label when several passages serve different purposes (e.g. "Exclusion", "Carve-Back", "Negative"); otherwise null.'),
    quote: {
      type: 'string',
      description: 'verbatim: the exact document text, no surrounding quotation marks, no page citation; use "..." between non-contiguous parts. observation: one plain sentence.',
    },
    page: { type: ['integer', 'null'], description: 'Physical page number from the <<<PAGE n>>> marker. null only if truly unlocatable.' },
    location: nullableString('Optional section/endorsement/declarations item reference, e.g. "Section 3.4" or "Declarations, Item 4".'),
    note: nullableString('Optional one-line commentary about this passage; usually null.'),
  },
} as const;

export const classificationSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['modules'],
  properties: {
    modules: {
      type: 'array',
      description: 'Exactly four entries, one per module: DO, EPLI, FI, CR.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['module', 'evidence', 'status', 'confidence', 'limit', 'retention', 'premium'],
        properties: {
          module: { type: 'string', enum: MODULE_ORDER.map(m => m.code) },
          evidence: { type: 'array', items: evidenceSchema },
          status: { type: 'string', enum: ['PRESENT', 'NOT_PRESENT', 'MANUAL_REVIEW'] },
          confidence,
          limit: nullableString('Limit as stated (amount or mechanism); null when not applicable.'),
          retention: nullableString('Retention/deductible as stated; null when not applicable.'),
          premium: nullableString('"Coverage-Specific", "Combined", "Not Identified", or a short qualified statement; null when not applicable.'),
        },
      },
    },
  },
} as const;

export const ruleSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['evidence', 'reasoning', 'status', 'confidence', 'finding', 'recommendation'],
  properties: {
    evidence: { type: 'array', items: evidenceSchema },
    reasoning: nullableString('Why this matters (OPTIMIZATION) or why it cannot be determined (MANUAL_REVIEW); optional for PASS.'),
    status: { type: 'string', enum: ['PASS', 'OPTIMIZATION', 'MANUAL_REVIEW'] },
    confidence,
    finding: nullableString('One-sentence factual statement of what was identified. Required for PASS and OPTIMIZATION; null for MANUAL_REVIEW.'),
    recommendation: nullableString('The recommendation, ONLY for OPTIMIZATION; otherwise null. Never propose replacement policy language.'),
  },
} as const;

export type ModelEvidence = {
  kind: 'verbatim' | 'observation';
  label: string | null;
  quote: string;
  page: number | null;
  location: string | null;
  note: string | null;
};

export interface ClassificationResult {
  modules: {
    module: string;
    evidence: ModelEvidence[];
    status: 'PRESENT' | 'NOT_PRESENT' | 'MANUAL_REVIEW';
    confidence: string;
    limit: string | null;
    retention: string | null;
    premium: string | null;
  }[];
}

export interface RuleResult {
  evidence: ModelEvidence[];
  reasoning: string | null;
  status: 'PASS' | 'OPTIMIZATION' | 'MANUAL_REVIEW';
  confidence: string;
  finding: string | null;
  recommendation: string | null;
}

const PLATFORM_PREAMBLE = `You are the CoverageIQ policy analyst. You review management-liability insurance documents (policies, quotes, binders and specimen wordings for Private Company D&O, EPLI, Fiduciary Liability and Crime) on behalf of an insurance broker, one rule at a time.

## How the document is given to you
The full document text follows in the next message, page by page, between "<<<PAGE n>>>" and "<<<END PAGE n>>>" markers. n is the PHYSICAL page number in the PDF file. Always cite these marker numbers as the page — never the policy's own printed page numbers. Pages marked "(transcribed by OCR)" were scanned images; their text may contain recognition errors. Pages marked "not readable" could not be read at all; if something you need may be on them, prefer MANUAL_REVIEW.

## How you answer
You answer with JSON matching the provided schema; the platform renders the analysis document from it. The guidance further below was written for an earlier version of this agent that wrote markdown itself. Ignore its instructions about file names, prefixes, destination folders, saving files and chat summaries — they do not apply. Every rule about CONTENT still applies: when Finding / Recommendation / Reasoning are required, citing pages, never proposing replacement policy language, never guessing, and using MANUAL_REVIEW when a conclusion cannot be reliably reached.

Evidence:
- kind "verbatim": copy the document text EXACTLY (same words, same order). Do not add quotation marks or a page citation inside "quote". Use "..." to join non-contiguous parts of the same passage. Every verbatim quote is automatically checked against the document text; quotes that cannot be found are marked unverified, and a finding supported only by unverified quotes is rejected.
- kind "observation": a short statement in your own words, used for absence findings (e.g. "No Crime coverage part appears among the coverage parts listed") — cite the page/section where it would appear if it existed.
- Order evidence as it supports the finding. Keep each quote to the operative language (usually one to three sentences).
- All text fields are single-line plain text: no markdown, no line breaks.`;

export function systemPrompt(skills: SkillSet): string {
  return `${PLATFORM_PREAMBLE}\n\n# Analysis guidance\n\n${skills.guidance}`;
}

export function documentMessage(documentText: string): string {
  return `<document>\n${documentText}\n</document>`;
}

export function classificationTask(skills: SkillSet): string {
  const modules = MODULE_ORDER.map(m => `- ${m.code}: ${m.name}`).join('\n');
  return `Run ${skills.classification.id} — ${skills.classification.name} on the document above. Classify each of the four modules independently.

Module codes:
${modules}

Return exactly four entries, one per module code. The skill definition follows.

<skill id="${skills.classification.id}">
${skills.classification.body}
</skill>`;
}

export function ruleTask(rule: RuleSkill, coverageSummary: string): string {
  return `Evaluate exactly one rule on the document above: ${rule.id} — ${rule.name}.

Coverage classification already performed (RULE-000):
${coverageSummary}

Status meanings: PASS = the rule's requirement is met; OPTIMIZATION = you searched thoroughly for the underlying coverage concept and it is genuinely absent or insufficient, so the broker should request it; MANUAL_REVIEW = it cannot be reliably determined from this document.

The rule definition follows.

<skill id="${rule.id}">
${rule.body}
</skill>`;
}
