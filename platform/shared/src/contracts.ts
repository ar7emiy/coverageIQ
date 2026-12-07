// ============================================================================
// Wire contracts shared by the backend and the Angular frontend.
//
// The coverage/flags shapes are IDENTICAL to the POC's contract
// (docs/DATA_CONTRACTS.md), so analysis files written by the Copilot-era agent
// and by this platform's agent are interchangeable. The platform adds a `job`
// object describing the background analysis of an uploaded PDF.
// ============================================================================

export type CoverageStatus = 'present' | 'not-present' | 'manual-review';
export type FlagStatus = 'pass' | 'optimization' | 'manual-review';

/** One verbatim quote. `quote` still ends with its "(Page n[, detail])" citation. */
export interface Evidence {
  label?: string;
  quote: string;
}

/** One RULE-000 module classification (always four, in MODULE_ORDER). */
export interface CoverageEntry {
  module: string;
  status: CoverageStatus;
  limit?: string;
  retention?: string;
  premium?: string;
  confidence?: string;
  evidence?: Evidence[];
}

/** One evaluated rule (DO-001, EPLI-003, ...). */
export interface Flag {
  id?: string;
  name: string;
  status: FlagStatus;
  confidence?: string;
  finding?: string;
  recommendation?: string;
  reasoning?: string;
  evidence?: Evidence[];
}

export interface ParsedAnalysis {
  coverage: CoverageEntry[];
  flags: Flag[];
}

/** Lifecycle of the background analysis of one uploaded PDF. */
export type JobStatus =
  | 'queued'
  | 'extracting'   // reading the PDF, OCR for scanned pages
  | 'classifying'  // RULE-000
  | 'evaluating'   // eligible rules, in parallel
  | 'complete'
  | 'failed';

export interface EvidenceVerification {
  /** Quotes found verbatim-ish on the cited page. */
  verified: number;
  /** Quotes found, but on a different page than cited — the page was corrected. */
  pageCorrected: number;
  /** Quotes that could not be located in the extracted text at all. */
  unverified: number;
  /** Absence findings ("no X appears…") that are not expected to match text. */
  notApplicable: number;
}

export interface JobInfo {
  prefix: string;
  status: JobStatus;
  /** Human-readable step, e.g. "Evaluating rules (5/8)". */
  stage?: string;
  progress?: { done: number; total: number };
  error?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  pageCount?: number;
  ocrPages?: number[];
  provider?: string;
  model?: string;
  usage?: { promptTokens: number; completionTokens: number; cachedTokens: number; calls: number };
  verification?: EvidenceVerification;
  /** Rules that failed to evaluate and were recorded as MANUAL_REVIEW. */
  ruleErrors?: { id: string; error: string }[];
}

/** GET /api/submissions item. */
export interface SubmissionSummary {
  prefix: string;
  filename: string;
  input: boolean;
  output: boolean;
  /** Modification time of the analysis file; changes when it is rewritten. */
  outputUpdatedAt?: string;
  job?: JobInfo;
}

/** GET /api/submissions/:prefix */
export interface SubmissionDetail extends ParsedAnalysis {
  prefix: string;
  filename: string;
  input: boolean;
  output: boolean;
  outputUpdatedAt?: string;
  job?: JobInfo;
}

/** GET /api/info — lets the UI show a "demo mode" banner, upload limits, etc. */
export interface PlatformInfo {
  version: string;
  provider: string;
  model: string;
  demoMode: boolean;
  maxUploadMb: number;
  rules: { id: string; name: string; family: string }[];
}

/** The four RULE-000 modules, in the order the snapshot must list them. */
export const MODULE_ORDER = [
  { code: 'DO', name: 'Private Company D&O' },
  { code: 'EPLI', name: 'Employment Practices Liability (EPLI)' },
  { code: 'FI', name: 'Fiduciary Liability' },
  { code: 'CR', name: 'Crime' },
] as const;

export type ModuleCode = (typeof MODULE_ORDER)[number]['code'];
