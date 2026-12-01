# CoverageIQ — Code Reference

Module-by-module map of the repository. Function names (not line numbers)
are used so the references stay valid as the files change. Behavior and
contracts are in [ARCHITECTURE.md](ARCHITECTURE.md) and
[DATA_CONTRACTS.md](DATA_CONTRACTS.md).

## Repository layout

```
coverageIQ/
├── README.md                       Run instructions + parser/skills notes (entry point)
├── CoverageIQ-UI-README.md         Original UI requirements & design rationale
├── package.json                    `npm start` → node server/server.js (zero dependencies)
├── docs/                           ← this documentation set
├── server/                         Node backend (CommonJS, stdlib only)
│   ├── config.js                   Paths, port, poll interval (+ commented real-OneDrive block)
│   ├── fileScanner.js              Scan + pair input/output by numeric prefix
│   ├── parseAnalysis.js            Markdown → {coverage, flags}  (only place that knows the format)
│   └── server.js                   HTTP routes + static hosting
├── server-python/                  Line-for-line port of server/ (stdlib only)
│   ├── config.py · file_scanner.py · parse_analysis.py · server.py
├── public/
│   ├── index.html                  The entire frontend (CSS + HTML + JS)
│   └── vendor/pdfjs/               Vendored pdf.js (pdf.min.mjs + pdf.worker.min.mjs)
├── skills/                         The reviewer half (consumed by the Copilot agent)
│   ├── AGENT_SYSTEM_INSTRUCTIONS.md
│   ├── RULE_TEMPLATE.md
│   ├── rules/<id>-<slug>/SKILL.md  14 skills: RULE-000, DO-001..008, EPLI-001..005
│   └── demo_skills*.md|…           Original plain-text rule drafts (history)
├── test_coverageIQ_data/           Default INPUT_DIR / OUTPUT_DIR with sample pairs
├── coverageiq-architecture.html    Stakeholder architecture deck (3 tabs)
├── coverageiq-production-plan.html Production plan/cost deck with speaker notes
├── coverageiq-mockup-v4.html       Earlier mockup (classic UI)
└── coverageiq-prototype-2026.html  Prototype of the current 2026 UI (precursor to public/index.html)
```

`.gitattributes` marks `public/vendor/**` as `-text` so the minified pdf.js
files never get line-ending rewrites. `.gitignore` excludes `node_modules/`,
`__pycache__/`, `Thumbs.db`, `.DS_Store`.

## Backend (Node ↔ Python)

The two backends are deliberately the same shape. Anything below applies to
both; the Python name is in parentheses.

### `config.js` (`config.py`)

Exports `INPUT_DIR`, `OUTPUT_DIR`, `POLL_INTERVAL_MS` (3000), `PORT` (5175).
Env overrides: `COVERAGEIQ_INPUT_DIR`, `COVERAGEIQ_OUTPUT_DIR`, `PORT`.
`ROOT` is the repo root; defaults point at `test_coverageIQ_data/`. A
commented-out second block holds the real OneDrive paths.
`POLL_INTERVAL_MS` is exported but **not read by the server** (the client has
its own constant).

### `fileScanner.js` (`file_scanner.py`)

| Symbol | Purpose |
|---|---|
| `INPUT_RE` / `OUTPUT_RE` | `^(\d+)_(.+)\.pdf$` and `^(\d+)_(.+)_analysis\.md$`, case-insensitive |
| `listDir(dir)` | `readdirSync`, returning `[]` on `ENOENT` (other errors propagate) |
| `scanSubmissions()` (`scan_submissions`) | Lists both folders, builds a `prefix → entry` map, returns `[{prefix, filename, input, output, inputFile, outputFile}]` sorted by `Number(prefix)` descending. `filename` = input stem, else output stem |

### `parseAnalysis.js` (`parse_analysis.py`)

Pure functions, no I/O. Public entry point: `parseAnalysisMarkdown(text)`
(`parse_analysis_markdown`) → `{coverage, flags}`.

| Function | Purpose |
|---|---|
| `STATUS_MAP`, `COVERAGE_STATUS_MAP` | Status text → UI status; unknown ⇒ `manual-review` |
| `fieldValue(lines, label)` | First `Label: value` line (case-insensitive) or `undefined` |
| `parseHeading(line)` | Strips `## `; returns `{id, name}` when text is `ID — Name` with `ID` ≈ `^[A-Za-z]{2,6}-\d+$`, else `{id: undefined, name: text}` |
| `parseEvidence(lines)` | Collects every `Evidence[ (Label)]:` line into `{label?, quote}` |
| `parseCoverageSnapshot(bodyLines)` | Splits the RULE-000 body on `\n(?=###\s)`, one coverage entry per `###` module |
| `parseRuleSection(lines)` | One flag from a `##` section |
| `parseAnalysisMarkdown(text)` | Splits on `\n(?=##\s)`; routes RULE-000 to the snapshot parser and everything else to `parseRuleSection` |

`parseAnalysis.js` ends with commented-out **superseded schemas** (flat
PASS/OPTIMIZATION/MANUAL_REVIEW without RULE-000; and the earliest
met/not-met/review with original/replacement/explanation) kept for history
only. The Python port does not carry them.

### `server.js` (`server.py`)

A bare `http.createServer` (Python: `ThreadingHTTPServer` + a
`BaseHTTPRequestHandler`). Routes, in order:

1. `GET /api/submissions` → trimmed scanner output (`prefix, filename, input, output`).
2. `GET /api/submissions/:prefix` → `404` if unknown; empty `coverage/flags` if no analysis; else read the `.md`, `parseAnalysisMarkdown`, return JSON. `500` on read error.
3. `GET /api/submissions/:prefix/pdf` → raw bytes with `Content-Type: application/pdf`.
4. Any other `GET` → `serveStatic` (`/` → `index.html`; MIME table; 404 on miss).
5. Anything else → `404`.

Implementation notes: every request calls `scanSubmissions()` afresh
(stateless). Python additionally ensures the resolved static path stays under
`public/` (`relative_to`), uses compact JSON separators, silences
`log_message`, and binds `0.0.0.0`. Node binds via `server.listen(PORT)`
(all interfaces) and prints one start-up line.

## Frontend — `public/index.html`

One file, three parts in order: `<style>` (design tokens + components), the
body markup, and one large classic `<script>` (plus a tiny `type="module"`
script in `<head>` that imports pdf.js and sets `window.pdfjsLib`, then fires
a `pdfjs-ready` event).

### Markup landmarks

`#splashScreen` (cube + Enter) · `#appShell` › `.workspace-main`
(`.top-navbar` with brand, `#docBtn`/`#docMenu` switcher, `#resetDeckBtn`,
`#togglePdfBtn`; `#workspaceScroll` for the dynamic content) ·
`#pdfSidebar` (`#pdfResizeHandle`, zoom controls, `#pdfDocScroll`) ·
`#loaderOverlay` (cube transition).

### Script sections (in file order)

| Section | Key symbols | Role |
|---|---|---|
| **Cube engine** | `createCubeEngine(canvas)` → `{playForward, playReverseCompressed, setStaticAssembled, shrinkAway, …}` | Three.js 3×3×3 cube logo + GSAP animations. Shared by splash and loader. `playReverseCompressed(dataPromise, onReady)` converges the cubes, idles (wave) if data isn't ready, then dissolves and calls `onReady` |
| **Splash** | `splashEngine`, `#enterBtn` handler | Starts `initDashboard()` while the boot animation plays, then reveals the app |
| **Data layer** | `POLL_INTERVAL_MS`, `MODULES`, status maps, state variables, `fetchSubmissions`, `fetchDetail`, `viewableSubmissions` | Server calls and the single global state. `fetchDetail` caches per prefix |
| **Evidence parsing** | `extractPageInfo`, `firstPageNumber`, `stripQuoteMarks`, `normalizeQuoteText` | Splits `(Page n, detail)` off each quote |
| **Evidence sections** | `collectSections(detail)`, `jumpEvidenceButton` | De-duplicates quotes into shared sections; builds `sections` and `sectionIdBySourceKey` |
| **PDF pane controller** | `buildPdfPane`, `showPdfRenderError`, `retryPdfRender`, `renderPdfHighlightState` | Chooses what the pane shows (none / unavailable / native iframe / no evidence / real render / error) and guards the render loop with the four `pdfPane*` flags and `pdfRenderToken` |
| **pdf.js + fuzzy match** | `waitForPdfjs`, `normalizeForMatch`, `wordOverlapScore`, `findBestWordMatch`, `extractPageWords`, `wordsToLineRects`, `renderRealPdfPane`, `RENDER_DENSITY` | Renders each page to a 2× canvas, builds per-word boxes from the text layer, locates each quote with a sliding-window word-overlap score (threshold 0.55), draws one highlight rect per line |
| **Linked selection** | `currentActiveSectionIds`, `selectRule`, `selectSection`, `scrollToSection`, `applyRuleDeckFilter`, `clearSectionFilter` | Rule → PDF and PDF → rule highlighting/filtering |
| **Doc switcher** | `renderDocMenu` | Dropdown, with *Analysis pending* / *Source PDF unavailable* tags |
| **Workspace** | `moduleTitle`, `flagsForModule`, `countByStatus`, `buildCoverageCardHtml`, `buildRuleCardHtml`, `buildColumnHtml`, `applyFilterAndSearch`, `renderWorkspace`, `toggleModule` | Builds coverage cards + 4-column rule deck; sorts issues first (`STATUS_SORT_ORDER`); preserves search focus and open `<details>` across re-renders |
| **Selection / polling** | `selectFile`, `poll`, `initDashboard` | Submission switching with loader, 3-second poll, default selection, fallback if selection vanishes |
| **PDF chrome** | `applyZoomToPage`, `adjustPdfZoom`, resize-handle listeners | CSS-only zoom (0.5×–4×, 0.2 steps); drag to resize the pane (min 320 px) |

### Rendering model

`renderWorkspace()` is the single render function. It reads module-level
state, replaces `#workspaceScroll.innerHTML`, re-attaches the filter/search
listeners, applies the filter, then calls `buildPdfPane()`. Anything that
changes state (poll, click, filter) just updates variables and calls it
again; the guards described above keep the expensive PDF work from repeating.

### Selection state diagram

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> RuleSelected: click rule card (selectRule)
    Idle --> SectionSelected: click highlight or "Jump to Page" (selectSection)
    RuleSelected --> RuleSelected: click another rule
    RuleSelected --> SectionSelected: click highlight
    SectionSelected --> Idle: click same highlight / Clear / Reset Deck
    RuleSelected --> Idle: click column header / Reset Deck
    SectionSelected --> Idle: click column header
```

`RuleSelected` highlights all passages cited by that rule and dims the rest;
`SectionSelected` dims other passages and filters the deck to the citing
rule(s).

## Skills directory

See [AGENT_AND_SKILLS.md](AGENT_AND_SKILLS.md). In short: one folder per rule
containing a single `SKILL.md` (YAML frontmatter `name` = folder name,
`description` = trigger condition, then Markdown rule logic).

## Test data

| File | Notes |
|---|---|
| `input/004_…pdf`, `input/005_…pdf` | 274-byte placeholder stubs (not real PDFs — the pane will report a render error) |
| `input/007_BHSI_DO_Policy_2014.pdf`, `input/008_DO_Policy_Wordings.pdf` | Real specimen policy wordings (~1.6 MB, ~0.7 MB) |
| `output/004`, `005`, `006`, `007`, `008 …_analysis.md` | Sample analyses; `005` and `006` are identical; `006` has no PDF (source-unavailable demo) |

## Running and checking

```bash
node server/server.js                  # or: python server-python/server.py
# open http://localhost:5175
curl localhost:5175/api/submissions
curl localhost:5175/api/submissions/008
curl -o out.pdf localhost:5175/api/submissions/008/pdf

# real folders instead of sample data
COVERAGEIQ_INPUT_DIR=/path/to/input COVERAGEIQ_OUTPUT_DIR=/path/to/output node server/server.js
```

There is no automated test suite in the repository. The parity claim between
the two backends was established by diffing their JSON; the same check is
easy to repeat (they match after JSON decoding).
