# CoverageIQ — running the app

> **Documentation:** the full architecture, functional overview, agent/skills
> guide, data contracts, code reference and known limitations are in
> [`docs/`](docs/README.md). This README focuses on running the app.

This is the working implementation of the UI described in
[CoverageIQ-UI-README.md](CoverageIQ-UI-README.md) and prototyped in
`coverageiq-mockup-v4.html`. Two interchangeable backends, same behavior,
same `public/` frontend — pick whichever runtime is available on the
machine.

## Run it — Node

```
node server/server.js
```

No `npm install` needed — zero dependencies.

## Run it — Python (if Node isn't an option)

```
python server-python/server.py
```

Standard library only — no `pip install` needed either.
[server-python/](server-python/) is a line-for-line port of `server/`
(same `config.py`/`file_scanner.py`/`parse_analysis.py`/`server.py` split,
same swappable-folder-path pattern in `config.py`) verified to return
the same JSON as the Node version against the same test data (identical once
decoded; Python escapes non-ASCII characters such as `—` as `\uXXXX`, so the
raw bytes differ slightly).

## Either way

Then open http://localhost:5175. By default it watches
`test_coverageIQ_data/input/` and `test_coverageIQ_data/output/`, which
already contain two sample pairs (prefixes `004` and `005`) so you can see
it working immediately.

## Switching from test data to the real folders

[server/config.js](server/config.js) (Node) / [server-python/config.py](server-python/config.py)
(Python) each have the active `INPUT_DIR`/`OUTPUT_DIR` assignment (test
data) plus a commented-out block below it pointing at the real OneDrive
folders. To switch: comment out the active assignment, uncomment the real
one. Same swap, same env-var override, in whichever one you're running.

Alternatively, leave the file alone entirely and pass env vars instead —
this overrides the test-data default without touching config.js/config.py
(same two env var names in both). In PowerShell:

```powershell
$env:COVERAGEIQ_INPUT_DIR = "C:\Users\smkenney\OneDrive\coverageIQ_AI\input"
$env:COVERAGEIQ_OUTPUT_DIR = "C:\Users\smkenney\OneDrive\coverageIQ_AI\output"
node server/server.js          # or: python server-python/server.py
```

## Naming convention & pairing

- Input: `[prefix]_[name].pdf`
- Output: `[prefix]_[name]_analysis.md`
- Files are paired **by prefix number only** (not by the name text), so a
  rename between input and output stays paired as long as the prefix matches.
- Pairing is bidirectional, not a gate — see `server/fileScanner.js`. A
  submission with only a PDF (analysis not written yet) or only an analysis
  (PDF missing) is still fully viewable and selectable; `/api/submissions`
  returns `input`/`output` booleans for every submission so the dropdown can
  tag whichever side is missing ("Analysis pending" for no output yet,
  "Source PDF unavailable" for no input) instead of disabling it.
  `GET /api/submissions/:prefix` mirrors this — it only 404s for a prefix
  that doesn't exist at all; a submission with no analysis yet returns
  `200` with empty `coverage`/`flags` rather than erroring.

To manually test the partial states: drop a `005_Something.pdf` into
`test_coverageIQ_data/input/` without a matching `_analysis.md` in `output/`
(or vice versa) and watch it show up tagged in the dropdown, selectable,
within a few seconds (polling interval is `POLL_INTERVAL_MS` in
`server/config.js`, default 3s).

## Skills, rule definitions & the agent's system instructions

`skills/RULE_TEMPLATE.md` is what an SME copies per rule to define its
intent, search guidance, and PASS/OPTIMIZATION/MANUAL_REVIEW decision logic.
`skills/rules/` holds the current filled-out rules — `RULE-000` (mandatory,
always runs first, classifies which coverage modules the document actually
provides), `DO-001` through `DO-008` (Private Company D&O), and `EPLI-001`
through `EPLI-005` (Employment Practices Liability — the first non-D&O
family; RULE-000 only unlocks these when it classifies EPLI as PRESENT).
Each rule lives in its own
`skills/rules/<rule-slug>/SKILL.md`, conforming to Copilot Cowork's Agent
Skills format: YAML frontmatter (`name` matching the folder, `description`
as a trigger condition) followed by markdown instructions — Copilot
identifies each skill by that frontmatter, not by filename, since every
file is literally named `SKILL.md`. `skills/AGENT_SYSTEM_INSTRUCTIONS.md` is
the actual system prompt to paste into the Copilot agent — deliberately
lean: the RULE-000 → skill-family gating table (D&O=PRESENT unlocks
`DO-*`, EPLI=PRESENT unlocks `EPLI-*`, etc.), the exact markdown output
format, the output filename convention, and a Destination Folder ID
placeholder. The prefix is extracted from the leading digits of whatever
filename the agent sees — the pairing logic only ever keys on the prefix,
never the full filename, so a suffix Copilot's upload may append doesn't
matter (see that file's opening warning). It intentionally says nothing
about *why* — no backend/POC
details, no repo layout, no mention of this UI or its polling — since the
agent doesn't need or use that context, only this repo's other docs do.

## The analysis `.md` → coverage + flags parser (read before touching flag data)

`server/parseAnalysis.js` (Node) / `server-python/parse_analysis.py`
(Python, a direct port — keep them in sync if this changes) is a single,
isolated, heavily-commented module that turns an analysis `.md` file's text
into what the UI renders. It is intentionally the **only** place in the app
that knows the markdown structure — `server.js`/`server.py` just calls
`parse_analysis_markdown(text)` and forwards the result as JSON;
`public/index.html` just renders whatever it receives.

The file always starts with one mandatory `RULE-000` section (parsed into
`coverage`, rendered as the **Coverage Snapshot panel** at the top of the
flags pane), followed by one section per eligible rule that was actually
evaluated (parsed into `flags`, rendered as the usual flag list below it):

```
## RULE-000 — Coverage Classification

### Private Company D&O
Status: PRESENT | NOT_PRESENT | MANUAL_REVIEW
Confidence: High | Medium | Low
Limit: <amount>
Retention: <amount>
Premium: Coverage-Specific | Combined | Not Identified
Evidence: "<quoted document language>"          (repeatable)
### Employment Practices Liability (EPLI)
...same fields, always all four modules, every time...

## <Rule ID> — <Rule Name>
Status: PASS | OPTIMIZATION | MANUAL_REVIEW
Confidence: High | Medium | Low

Finding: <what was identified — PASS/OPTIMIZATION>
Recommendation: <the ask — OPTIMIZATION only>
Evidence: "<quoted document language>"          (repeatable)
Evidence (<Label>): "<quoted document language>" (repeatable, labeled)
Reasoning: <why it matters, or why MANUAL_REVIEW>
```

See `test_coverageIQ_data/output/004_Beacon_Robotics_DO_Renewal_analysis.md`
for a worked example (Coverage Snapshot + all four DO rules, one per status).

If the real agent output ever needs to diverge from this, update
`server/parseAnalysis.js` and `skills/AGENT_SYSTEM_INSTRUCTIONS.md` together
— they must stay in sync. As long as `parseAnalysisMarkdown()` keeps
returning:

```js
{
  coverage: [{ module: string, status: 'present' | 'not-present' | 'manual-review',
               limit?: string, retention?: string, premium?: string,
               confidence?: string, evidence?: [{ label?: string, quote: string }] }],
  flags: [{ id?: string, name: string, status: 'pass' | 'optimization' | 'manual-review',
            confidence?: string, finding?: string, recommendation?: string, reasoning?: string,
            evidence?: [{ label?: string, quote: string }] }]
}
```

nothing in the server routing or the frontend needs to change. Two prior
draft schemas are kept commented out at the bottom of `parseAnalysis.js` for
reference only — neither is used anymore:
1. Flat PASS/OPTIMIZATION/MANUAL_REVIEW with no RULE-000/coverage split.
2. The earliest draft: `met`/`not-met`/`review` with `original`/`replacement`.

## What's not wired up yet

- **PDF pane**: now renders the real PDF with pdf.js (vendored in
  `public/vendor/pdfjs/`) and highlights each cited passage; the earlier
  "static placeholder" note no longer applies. Remaining gap: scanned /
  image-only PDFs have no text layer, so they only get page-level navigation
  (no pinpoint highlight) until OCR is added — Phase 2.
- **File-watcher vs. polling**: polling was chosen as the simpler POC build
  (README section 9 leaves this open); the interval lives in
  `server/config.js` / `server-python/config.py` and, separately, in
  `public/index.html` (`POLL_INTERVAL_MS`) — the server value is not used by
  the client.
- **Evidence highlighting** (formerly a TODO): implemented. Each Evidence quote
  is fuzzy-matched (normalized word overlap, threshold 0.55) against the
  PDF.js text layer of its cited page, and clicking works in both directions
  (rule card ⇄ PDF passage). Because LLM-transcribed quotes drift from the
  source text, exact-string matching is deliberately not used.
- Other rough edges and suggested hardening (CDN-hosted three.js/GSAP, no
  auth, no automated tests, …) are collected in
  [`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md).
