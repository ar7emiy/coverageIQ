# Analysis pipeline

This is what happens between "PDF uploaded" and "analysis written". The code
lives in `backend/src/pdf/` and `backend/src/agent/`.

## 1. PDF processing (`pdf/extract.ts`)

| Step | Tool | Notes |
|---|---|---|
| Validate | `pdfinfo` | Rejects damaged, truncated or password-protected files with a user-facing error. Enforces `MAX_PAGES`. |
| Extract | `pdftotext -enc UTF-8` | Reading order (not `-layout`), so sentences stay contiguous for quoting and matching. Output is split per page on form feeds. Soft hyphens and runs of blank lines are cleaned. |
| Detect scans | — | A page with fewer than `SCANNED_PAGE_MIN_CHARS` letters or digits counts as scanned. |
| OCR | `pdftoppm -r OCR_DPI` → vision model | Up to `OCR_MAX_PAGES` scanned pages are rendered to PNG and transcribed verbatim by the vision deployment. Pages past the cap, or all scanned pages when OCR is off or unavailable, are marked "not readable" and listed in the job's warnings. |

**Page numbers are physical.** Page *n* is the *n*-th page of the file, which
is the numbering pdf.js uses in the viewer. The model sees each page wrapped
in markers:

```
<<<PAGE 7>>>
...text...
<<<END PAGE 7>>>
```

It is told to cite those numbers, never the policy's printed page labels.

OCR'd pages get citations and evidence verification. The viewer jumps to them
but cannot draw a pinpoint highlight, because the PDF has no text layer there
to highlight.

## 2. Skills (`agent/skills.ts`)

The pipeline reads the repository's `skills/` folder at startup. It is the
same folder the Copilot Studio agent uses, and it is read-only.

- **Guidance.** `AGENT_SYSTEM_INSTRUCTIONS.md` becomes the system prompt. Its
  "Your job" section is left out, because that section describes the
  OneDrive/MCP workflow. A short platform preamble replaces it: work from the
  marked pages, cite physical pages, output JSON.
- **Rules.** Every `skills/rules/<slug>/SKILL.md` file with `## Rule ID` and
  `## Rule Name` sections becomes a rule.
  - The family (`DO`, `EPLI`, `FI`, `CR`) comes from the ID prefix.
  - `RULE-000` is the classification step.

Adding or editing a skill file changes the analysis after a restart. No code
change is needed.

## 3. Agent (`agent/pipeline.ts`, `agent/prompts.ts`, `agent/llm.ts`)

```mermaid
flowchart TD
  D[Extracted pages] --> C[RULE-000 classification<br/>DO / EPLI / FI / CR present?]
  C -->|present families only| R[Rule evaluations<br/>parallel, LLM_CONCURRENCY]
  R --> V[Evidence verification]
  C --> V
  V --> M[Render POC markdown]
```

**Order of calls.** One call classifies the coverage parts (RULE-000). Then
one call is made per gated rule: a rule runs only if its family's coverage
part is `PRESENT`. Absent families produce no rule sections, which is what the
POC format expects.

**Message layout.** Each call is `system` (guidance), then `user` (the whole
document), then `user` (the task: the rule's skill file). The system and
document prefix is identical across all calls for a document, so Azure
OpenAI's automatic prompt caching applies. The job records cached token
counts.

**Structured output.** Requests use `response_format: json_schema` with
`strict: true`.

- The schemas list evidence and reasoning **before** status and confidence,
  so the model gathers evidence before it commits to a verdict.
- Evidence items are either `verbatim` (an exact quote with a page) or an
  `observation` (an agent statement such as "no Crime part appears among the
  coverage parts").

**Failure handling.**

- The SDK retries `429` and `5xx` with backoff (`LLM_MAX_RETRIES`).
- Truncated or invalid JSON gets one more attempt.
- A rule that still fails becomes `MANUAL_REVIEW`, with the error in its
  reasoning and in `jobs/NNN.json → ruleErrors`; the other rules are kept.
- Refusals and content-filter blocks are reported as such.
- If classification itself fails, the job fails.

**Providers.**

| `LLM_PROVIDER` | Auth | Notes |
|---|---|---|
| `azure-openai` | `AZURE_OPENAI_API_KEY`, or Entra ID through `DefaultAzureCredential` (managed identity, workload identity, `az login`) when the key is empty | Deployment-based URL plus `api-version`. A separate vision deployment is optional. |
| `openai` | `OPENAI_API_KEY` | Any OpenAI-compatible endpoint (`OPENAI_BASE_URL`), for non-Azure clouds or a gateway. Must support `json_schema` structured outputs. |
| `mock` | none | Demo mode: keyword matching, every rule `MANUAL_REVIEW`, no OCR. |

**Model requirements.** The model needs structured outputs (`json_schema`,
strict) and a context window large enough for the document plus about 10k
tokens. For OCR it must accept image input. GPT-4o, GPT-4.1 and the GPT-5
family deployments qualify.

## 4. Evidence verification (`agent/verify.ts`)

Every `verbatim` quote is searched for in the extracted text before it is
written out.

- **Normalization.** Case, punctuation, curly quotes and dashes, line-break
  hyphenation and whitespace are ignored. `...` splits a quote into fragments
  that are matched in order.
- **Long quotes** (20 tokens or more) match on their first and last 8 tokens,
  which tolerates column breaks and footnote markers in the middle.
- **Page tolerance.** A quote may start on the cited page and run onto the
  next.

| Outcome | Effect |
|---|---|
| Found on the cited page | Kept as is. |
| Found on another page | The page number is corrected; counted as `pageCorrected`. |
| Not found | Label prefixed `Unverified — …`; counted as `unverified`. |
| `observation` | Not searched. |

If a `PASS` or `OPTIMIZATION` verdict rests **only** on unverified quotes, it
is downgraded to `MANUAL_REVIEW`. The reason is appended to the reasoning.
The viewer styles unverified evidence differently, and the job summary shows
the counts.

## 5. Output (`shared/src/renderer.ts`)

The renderer writes exactly the markdown contract the POC parser reads:

- `## RULE-000 — Coverage Classification` with the four `###` modules, in
  order;
- then one `## ID — Name` section per rule with `Status`, `Confidence`,
  `Finding`, `Recommendation`, `Evidence (Label): "quote" (Page n, location)`
  lines and `Reasoning`.

Tests check that the POC's own `server/parseAnalysis.js` parses the
platform's output into the same structure as the platform parser does.

## Limits and known gaps

- **Document size.** The whole document goes in every prompt.
  `MAX_DOCUMENT_CHARS` (default 400,000, about 100k tokens) rejects documents
  that would overflow a 128k-context deployment. Raise it for larger-context
  models. There is no chunking or retrieval.
- **Cost.** About 1 + (number of gated rules) model calls per document. With
  prompt caching, most input tokens after the first call are billed at the
  cached rate. Each job records its token usage.
- **Tables and forms.** `pdftotext` flattens complex declaration-page tables.
  The model usually still reads limits and retentions correctly, but check
  them against the PDF, which the viewer makes easy.
- **OCR.** Bounded by `OCR_MAX_PAGES` and the vision model's accuracy. No
  local OCR engine is bundled.
- **No real-Azure test in CI.** The Azure request contract (URL, `api-key`
  header, `api-version`, strict schema, vision payload, error mapping) is
  tested against a local fake endpoint. Validate against your own deployment
  before production.
- **Not legal advice.** The output supports an underwriter's or broker's
  review; it does not replace it. `MANUAL_REVIEW` means a human must look.
