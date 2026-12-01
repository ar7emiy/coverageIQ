# CoverageIQ — Data Contracts

Three contracts hold the system together. All three are enforced by
convention (there is no schema validation), so this page is the reference.

1. **Filesystem contract** — file names and folders (agent ⇄ server)
2. **Analysis markdown contract** — the text the agent writes (agent ⇄ parser)
3. **HTTP/JSON contract** — what the server returns (server ⇄ browser)

```
 agent ──(1) files──► scanner ──┐
 agent ──(2) markdown─► parser ─┴─► server ──(3) JSON──► browser
```

## 1. Filesystem contract

| | Input (policy) | Output (analysis) |
|---|---|---|
| Folder | `INPUT_DIR` | `OUTPUT_DIR` |
| Pattern (case-insensitive) | `^(\d+)_(.+)\.pdf$` | `^(\d+)_(.+)_analysis\.md$` |
| Example | `004_Beacon_Robotics_DO_Renewal.pdf` | `004_Beacon_Robotics_DO_Renewal_analysis.md` |
| Written by | A person (POC) / originally an MCP copy | The Copilot agent via the OneDrive MCP write procedure |

Rules:

- **Pairing key = the leading digits only.** `004_Acme.pdf` pairs with
  `004_anything_analysis.md`. The digits are kept as a *string*, so `004` and
  `4` are different submissions; they are sorted numerically
  (`Number(prefix)`), highest first = "latest".
- A submission exists if **either** file exists. Non-matching filenames are
  ignored silently.
- The display name (`filename`) is the input file's stem if there is one,
  otherwise the analysis file's stem.
- If several files in one folder share a prefix, the last one encountered in
  directory-listing order is used.
- A missing folder is treated as empty (`ENOENT` ⇒ `[]`), not an error.
- The server only ever **reads**; it never writes, moves or deletes.

## 2. Analysis markdown contract

The parser (`parseAnalysisMarkdown` / `parse_analysis_markdown`) splits the
file on lines that start with `## ` (level-2 headings; `### ` does not split).
The first section whose heading ID is `RULE-000` becomes the **coverage
snapshot**; every other `##` section becomes one **flag**.

### Grammar

```
## RULE-000 — Coverage Classification
### <Module name>                       (exactly four, in this order:
Status: PRESENT | NOT_PRESENT | MANUAL_REVIEW        Private Company D&O,
Confidence: High | Medium | Low                      Employment Practices Liability (EPLI),
Limit: <text>                  (optional)            Fiduciary Liability, Crime)
Retention: <text>              (optional)
Premium: Coverage-Specific | Combined | Not Identified
Evidence: "<quote>" (Page n[, detail])         (repeatable)
Evidence (<Label>): "<quote>" (Page n)         (repeatable, labeled)

## <ID> — <Name>                        ID matches ^[A-Za-z]{2,6}-\d+$
Status: PASS | OPTIMIZATION | MANUAL_REVIEW
Confidence: High | Medium | Low
Finding: <text>                (optional)
Recommendation: <text>         (optional; OPTIMIZATION)
Evidence: "<quote>" (Page n[, detail])         (repeatable)
Evidence (<Label>): "<quote>" (Page n)         (repeatable, labeled)
Reasoning: <text>              (optional)
```

### Parsing rules (verified against the code)

| Aspect | Behavior |
|---|---|
| Field syntax | `Label: value` on a **single line**, label case-insensitive, value trimmed. Only the first occurrence of a field is used (except Evidence, which collects all). Continuation lines of a paragraph are **dropped** — keep every field on one line |
| Lines | Split on `\n`, each line trimmed (so CRLF is fine); blank lines ignored |
| Heading | `## ID — Name` where the separator is an em dash `—` or `-` surrounded by spaces. If the text before the separator doesn't look like `AB-123`, the whole heading becomes the name and **no ID** is assigned |
| Status mapping | Flags: `pass`→`pass`, `optimization`→`optimization`, `manual_review`/`manual review`→`manual-review`. Coverage: `present`→`present`, `not_present`/`not present`→`not-present`, `manual_review`/`manual review`→`manual-review`. **Anything unrecognised or missing ⇒ `manual-review`** (safe default) |
| Coverage module name | Taken verbatim from the `###` heading text |
| Evidence | Regex `^Evidence(?:\s*\(([^)]*)\))?:\s*(.*)$`; `label` is the text in parentheses (omitted if none); `quote` is the rest of the line **including** the trailing `(Page …)` citation — the frontend splits that off |
| Optional fields | Omitted from the JSON entirely when empty/absent |
| RULE-000 detection | Heading ID equals `RULE-000` (case-insensitive) |

### Gotchas (all reproduced)

- **Text before the first `##`** (a preamble) is treated as a section and
  becomes a spurious flag named after its first line, status `manual-review`.
  The system prompt forbids prose outside `##` sections for exactly this
  reason.
- **A heading without a `FAMILY-NNN` ID** is parsed but the UI shows flags
  only inside module columns selected by ID prefix, so it never appears.
- **Coverage is positional in the UI.** `coverage[0..3]` are rendered as
  DO, EPLI, FI, CR. If RULE-000 omitted a module or reordered them, a card
  would show the wrong module. Always emit all four, in order.
- An empty `Evidence:` line yields an evidence entry with an empty quote.

### Minimal valid example

```markdown
## RULE-000 — Coverage Classification

### Private Company D&O
Status: PRESENT
Confidence: High
Limit: $2,000,000
Retention: $25,000
Premium: Combined
Evidence: "Directors & Officers Liability — $2,000,000, Retention $25,000" (Page 3, Declarations, Item 4)

### Employment Practices Liability (EPLI)
Status: NOT_PRESENT
Confidence: High
Evidence: "Employment Practices Liability — Not Purchased" (Page 3, Declarations, Item 4)

### Fiduciary Liability
Status: NOT_PRESENT
Confidence: Medium
Evidence: "No Fiduciary Liability line item appears among the coverage parts listed." (Page 3, Declarations, Item 4)

### Crime
Status: NOT_PRESENT
Confidence: Medium
Evidence: "No Crime/Fidelity line item appears among the coverage parts listed." (Page 3, Declarations, Item 4)

## DO-002 — Insured vs. Insured / Bankruptcy Carve-Back
Status: OPTIMIZATION
Confidence: High

Finding: Insured vs. Insured exclusion identified; no qualifying bankruptcy-related carve-back identified.
Recommendation: Consider requesting bankruptcy-related carve-backs to the Insured vs. Insured exclusion …
Evidence (IVI Provision): "…no Claim shall be covered hereunder which is brought by or on behalf of the Company …" (Page 9, Section VI.C)
Reasoning: The IVI exclusion as written contains no exception for claims brought by a bankruptcy trustee …
```

More complete examples: `test_coverageIQ_data/output/*_analysis.md`.

## 3. HTTP / JSON contract

Base URL `http://localhost:5175` (configurable port). All JSON responses are
UTF-8. Python escapes non-ASCII characters as `\uXXXX` and Node emits raw
characters, so the two backends are **semantically identical but not
byte-identical** (a minor correction to the README's wording).

### `GET /api/submissions`

```json
[
  { "prefix": "008", "filename": "DO_Policy_Wordings",   "input": true,  "output": true  },
  { "prefix": "006", "filename": "Nimbus_Tech_DO_Quote", "input": false, "output": true  },
  { "prefix": "004", "filename": "Beacon_Robotics_DO_Renewal", "input": true, "output": false }
]
```

Sorted by `Number(prefix)` descending. No filtering.

### `GET /api/submissions/:prefix`

`:prefix` is `\d+`. Responses:

| Status | Body | When |
|---|---|---|
| `200` | `{ prefix, filename, coverage, flags }` | Analysis exists and was parsed |
| `200` | `{ prefix, filename, coverage: [], flags: [] }` | PDF exists but no analysis yet (**not** an error) |
| `404` | `{ "error": "Unknown submission" }` | No file at all for that prefix |
| `500` | `{ "error": "Could not read analysis file" }` | I/O failure reading the analysis |

Payload types:

```ts
type Evidence = { label?: string; quote: string };   // quote includes the "(Page n, …)" suffix

type CoverageEntry = {
  module: string;                                    // heading text of the ### subsection
  status: 'present' | 'not-present' | 'manual-review';
  limit?: string; retention?: string; premium?: string; confidence?: string;
  evidence?: Evidence[];
};

type Flag = {
  id?: string;                                       // e.g. "DO-002"
  name: string;
  status: 'pass' | 'optimization' | 'manual-review';
  confidence?: string; finding?: string; recommendation?: string; reasoning?: string;
  evidence?: Evidence[];
};

type Detail = { prefix: string; filename: string; coverage: CoverageEntry[]; flags: Flag[] };
```

As long as the parser keeps returning `{coverage, flags}` of these shapes,
neither the routing nor the frontend needs to change.

### `GET /api/submissions/:prefix/pdf`

`200 application/pdf` with `Content-Length`; `404` (empty body) if the
submission has no input PDF; `500` on read failure. Served by both the native
`<iframe>` (pending state) and pdf.js (ready state).

### Static files

Everything else is served from `public/`; `/` maps to `index.html`. Node's
MIME table covers `.html .js .mjs .css .svg .wasm`; other types fall back to
`application/octet-stream` (Python also consults `mimetypes`).

## 4. Frontend-derived contracts

Not part of the wire format, but derived from it by `public/index.html`:

- **Page citation.** `extractPageInfo(quote)` matches a trailing
  `\(Pages?\s+([^,)]+)(?:,\s*([^)]+))?\)` → `{page, detail, text}`; ranges
  like `8-10` use the first number (`firstPageNumber`) as the highlight target.
  No trailing citation ⇒ `page: null` ⇒ "Page unknown", no jump link.
- **Section identity.** Evidence from RULE-000 and rules is de-duplicated by
  `page + normalized text`; section IDs are `sec-0`, `sec-1`, … in discovery
  order (coverage evidence first, then flags in file order). Rule keys are
  `flag<index>` into the `flags` array; coverage evidence uses `cov<i>-<n>`.
- **Module routing.** A flag belongs to the column whose code is a prefix of
  its ID followed by `-` (`DO-`, `EPLI-`, `FI-`, `CR-`), case-insensitive.
