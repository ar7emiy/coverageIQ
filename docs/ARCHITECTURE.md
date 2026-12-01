# CoverageIQ — Architecture

> Audience: engineers and technical stakeholders who need to understand how
> the pieces fit together, why they were built this way, and where the
> boundaries are. For *what the product does for a user* see
> [FUNCTIONAL_OVERVIEW.md](FUNCTIONAL_OVERVIEW.md); for file-by-file detail
> see [CODE_REFERENCE.md](CODE_REFERENCE.md).

## 1. Intent

CoverageIQ tells an insurance broker **what can be improved** about a
submitted Directors & Officers (D&O) / management-liability policy or quote.
It is deliberately split into two halves that never talk to each other
directly:

| Half | Lives in | Job |
|---|---|---|
| **The reviewer** | A Microsoft Copilot agent (system instructions + a library of "skills") | Read the PDF, apply SME-authored rules, write one structured markdown analysis file |
| **The viewer** | This repository's web app | Watch two folders, parse the analysis markdown, and present coverage + findings next to the source PDF with clickable, highlighted evidence |

The **only interface between them is a folder pair and a file-naming
convention**. The agent never calls the web app; the web app never calls the
agent. Because of that, either half can be replaced or scaled independently
(see §9, path to production).

**This repository contains:** the viewer (Node + Python backends, one
frontend), the agent's system instructions, the skill (rule) library, sample
data, and design/planning documents. **It does not contain** the Copilot
agent itself or the OneDrive MCP write tool — those are configured in
Microsoft's tooling and consume the files in `skills/`.

## 2. System context

```mermaid
flowchart LR
    Broker([Broker]) -->|attaches policy PDF<br/>named prefix_name.pdf| Agent

    subgraph M365["Microsoft 365 / Copilot"]
        Agent["Copilot agent<br/>system instructions + skills<br/>(skills/ in this repo)"]
        MCP["OneDrive MCP<br/>write tool"]
        OD[("OneDrive<br/>coverageIQ_AI/<br/>input/ + output/")]
        Agent -->|analysis .md + Destination Folder ID| MCP
        MCP -->|write file| OD
    end

    OD -->|OneDrive sync client<br/>mirrors to local disk| Local[("Local folders<br/>INPUT_DIR / OUTPUT_DIR")]

    subgraph App["CoverageIQ web app (this repo)"]
        Server["HTTP server<br/>Node or Python<br/>scan + pair + parse"]
        UI["Browser UI<br/>public/index.html"]
        Server <-->|"GET /api/* every 3 s"| UI
    end

    Local -->|read-only| Server
    Agent -.->|short chat summary| Broker
    UI -->|findings + evidence| Broker
```

Reading the diagram left to right:

1. The broker gives the Copilot agent a policy PDF whose filename starts with a
   numeric prefix (`004_Beacon_Robotics_DO_Renewal.pdf`).
2. The agent, driven by `skills/AGENT_SYSTEM_INSTRUCTIONS.md` and the rule
   skills, produces **one** markdown analysis and writes it to the OneDrive
   folder identified by a *Destination Folder ID* via the OneDrive MCP write
   procedure. It replies in chat with a short summary only.
3. The input PDF and the output analysis end up in the `input/` and
   `output/` folders. The web app does **not** talk to OneDrive's API: it
   reads **local paths** (see `server/config.js`) that are OneDrive-synced
   folders on the machine running the server, so the OneDrive sync client is
   the transport.
4. The web app's server polls those folders, pairs files by prefix, parses the
   markdown to JSON, and the browser renders it alongside the PDF.

> **POC deviation (documented in the repo):** the original design had an MCP
> tool also copy the uploaded PDF into `input/`. That copy was unreliable
> during testing, so for the POC a person places the PDF in `input/` by hand,
> already named `{prefix}_{name}.pdf`. The viewer cannot tell the difference —
> it only looks at the folders. See `CoverageIQ-UI-README.md` §2.

> **Terminology note:** the project owner describes the agent as a Copilot
> Studio agent. The repo's own docs call it the "M365 Copilot agent" and
> format skills for "Copilot Cowork's Agent Skills" uploader
> (`SKILL.md` + YAML frontmatter). Both refer to the same Microsoft Copilot
> agent that consumes `skills/`.

## 3. Components

| # | Component | Path | Responsibility |
|---|---|---|---|
| 1 | Agent system prompt | `skills/AGENT_SYSTEM_INSTRUCTIONS.md` | The prompt pasted into the Copilot agent: orchestration order, gating table, exact output format, filename rule |
| 2 | Skill library | `skills/rules/*/SKILL.md` (14 skills) | One SME-authored rule per folder: what to search for, decision steps, PASS / OPTIMIZATION / MANUAL_REVIEW logic |
| 3 | Rule template | `skills/RULE_TEMPLATE.md` | Authoring template + Agent Skills frontmatter requirements |
| 4 | Config | `server/config.js`, `server-python/config.py` | Input/output folder paths, port, poll interval; env-var overrides |
| 5 | File scanner | `server/fileScanner.js`, `server-python/file_scanner.py` | List both folders, regex-match filenames, pair by numeric prefix |
| 6 | Analysis parser | `server/parseAnalysis.js`, `server-python/parse_analysis.py` | **The only code that knows the markdown format.** Markdown → `{coverage, flags}` |
| 7 | HTTP server | `server/server.js`, `server-python/server.py` | 3 JSON/PDF API routes + static hosting of `public/` |
| 8 | Frontend | `public/index.html` (single file, ~1,900 lines) | Splash, submission switcher, coverage cards, rule deck, PDF pane with fuzzy evidence highlighting |
| 9 | Vendored pdf.js | `public/vendor/pdfjs/` | PDF rendering + text-layer extraction, served same-origin |
| 10 | Sample data | `test_coverageIQ_data/{input,output}/` | Default folders so the app works out of the box |
| 11 | Design docs | `coverageiq-architecture.html`, `coverageiq-production-plan.html`, mockups | Stakeholder-facing architecture/roadmap decks and UI prototypes (not executed) |

Components 1–3 are the *reviewer half*; 4–10 are the *viewer half*.

## 4. End-to-end data flow

```mermaid
sequenceDiagram
    autonumber
    participant B as Broker
    participant A as Copilot agent
    participant O as OneDrive (input/ output/)
    participant S as CoverageIQ server
    participant U as Browser UI

    B->>O: PDF placed as 004_Name.pdf (manual in POC)
    B->>A: Attach PDF + Destination Folder ID
    A->>A: Extract prefix = leading digits of filename
    A->>A: RULE-000: classify D&O / EPLI / Fiduciary / Crime
    A->>A: Run every skill in each PRESENT family (DO-*, EPLI-*)
    A->>A: Assemble ONE markdown doc (snapshot first, then rule sections)
    A->>O: MCP write 004_Name_analysis.md to Destination Folder
    A-->>B: Short chat summary (not the document)

    loop every 3 s (POLL_INTERVAL_MS)
        U->>S: GET /api/submissions
        S->>O: readdir input/ + output/, pair by prefix
        S-->>U: [{prefix, filename, input, output}]
    end
    U->>S: GET /api/submissions/004 (once analysis exists; cached client-side)
    S->>O: read 004_*_analysis.md
    S->>S: parseAnalysisMarkdown(text)
    S-->>U: {coverage[], flags[]}
    U->>S: GET /api/submissions/004/pdf
    S-->>U: raw PDF bytes
    U->>U: pdf.js renders pages, fuzzy-matches each evidence quote, draws highlights
```

### State machine of one submission

A submission exists as soon as **either** file exists (pairing is
bidirectional, not a gate):

| `input` | `output` | State | UI behavior |
|---|---|---|---|
| ✔ | ✘ | Analysis pending | "Analysis in progress" panel; PDF shown in native browser viewer |
| ✔ | ✔ | Ready | Coverage snapshot + rule deck + PDF pane with highlights |
| ✘ | ✔ | Source unavailable | Findings render; PDF pane says the PDF wasn't found (rarer, anomalous) |
| — | — | Waiting | No submissions anywhere → empty-state message |

## 5. Key design decisions (and the reasoning in the repo)

1. **Folders + filename convention as the integration contract.** Zero
   coupling between the agent and the app; works with whatever Copilot can
   write via MCP. *Pairing keys on the leading digits only*, never the rest of
   the name, so Copilot's upload renaming (e.g. an appended `-1d1d935a`) or a
   readable-name change in the output doesn't break the pair
   (`fileScanner.js`, commit "Drop Input Folder ID").
2. **Markdown as the data layer; no database.** The agent's native output is
   text, SMEs can read/diff it, and the parser turns it into JSON on demand.
   Stateless server ⇒ nothing to migrate or back up for the POC.
3. **One parser, isolated.** `parseAnalysis.js` / `parse_analysis.py` is the
   *only* place that understands the markdown schema; the server forwards
   JSON and the frontend renders whatever it gets. If the agent's output
   format changes, change the parser **and**
   `AGENT_SYSTEM_INSTRUCTIONS.md` together.
4. **RULE-000 gating.** A mandatory first skill decides which coverage
   modules are actually *purchased* (not merely mentioned), and only those
   families' rules run. This prevents nonsense findings (e.g. EPLI rules
   against a policy that declined EPLI) and makes the "classification itself
   is the flag" for ambiguous cases.
5. **Three-valued outcomes, with MANUAL_REVIEW as a first-class result.** The
   agent is instructed never to guess; uncertainty is surfaced, not hidden.
   The parser defaults unknown statuses to `manual-review` for the same
   reason.
6. **Evidence-first, page-cited.** Every quote carries `(Page n[, detail])`.
   The UI uses that to link rule cards ↔ PDF passages in both directions.
7. **Concept-level search, not keyword matching.** System instructions and
   each skill emphasize recognising a coverage *mechanism* under carrier-
   specific names (e.g. Additional Side A appears as "Side A DIC",
   "Non-Indemnifiable Loss", "Independent Director Liability").
8. **Two interchangeable backends.** Node (zero deps) and Python (stdlib
   only), same routes, same module split, so the app runs on whichever runtime
   a locked-down corporate laptop has. They return *semantically* identical
   JSON (Python escapes non-ASCII as `\uXXXX`; Node emits raw UTF-8 — see
   [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)).
9. **Polling, not file-watching.** Simpler for a POC and robust against
   OneDrive's sync behavior; interval is a single config value.
10. **pdf.js vendored same-origin.** A CDN request silently hung on some
    corporate networks and, combined with the 3-second poll, produced an
    infinite "Loading…" loop. The fix (commit `333c8b3`) vendored pdf.js and
    added an overall 20 s timeout plus a sticky error state with a Retry
    button.

## 6. Backend architecture

```
config  ──►  fileScanner  ──►  server  ◄──  parseAnalysis
(paths,      (readdir ×2,      (routes,      (markdown → JSON,
 port,        regex match,      static,       pure function,
 poll)        pair by prefix)   PDF bytes)    no I/O)
```

### Routes

| Method & path | Returns | Notes |
|---|---|---|
| `GET /api/submissions` | `[{prefix, filename, input, output}]`, latest (highest prefix) first | `input`/`output` are booleans; never filtered |
| `GET /api/submissions/:prefix` | `{prefix, filename, coverage, flags}` | `404 {error}` only for an unknown prefix. Input-only ⇒ `200` with empty `coverage`/`flags`. `500` if the file can't be read |
| `GET /api/submissions/:prefix/pdf` | `application/pdf` bytes | `404` if no input PDF |
| `GET /*` | Static file from `public/` (`/` → `index.html`) | Python additionally guards traversal via `resolve()` + `relative_to()` |

Filename patterns (case-insensitive):

```
input : ^(\d+)_(.+)\.pdf$
output: ^(\d+)_(.+)_analysis\.md$
```

Every request re-scans the directories (no server-side cache), so the server
is always consistent with disk. Output filename choice: if two output files
share a prefix, the last one seen in directory order wins.

### Configuration

`server/config.js` / `server-python/config.py`:

| Setting | Default | Override |
|---|---|---|
| `INPUT_DIR` | `test_coverageIQ_data/input` | env `COVERAGEIQ_INPUT_DIR` |
| `OUTPUT_DIR` | `test_coverageIQ_data/output` | env `COVERAGEIQ_OUTPUT_DIR` |
| `PORT` | `5175` | env `PORT` |
| `POLL_INTERVAL_MS` | `3000` | edit file (note: the *frontend* has its own `POLL_INTERVAL_MS = 3000` constant in `index.html` — the server value is not currently sent to the client) |

Each config file also carries a commented-out block for the real OneDrive
paths (`C:\Users\smkenney\OneDrive\coverageIQ_AI\{input,output}`); the swap is
"comment out the active block, uncomment the other", or just set the env vars.

## 7. Frontend architecture

A single static HTML file with inline CSS and one classic `<script>` plus a
small `<script type="module">` for pdf.js. No build step, no framework.

```mermaid
flowchart TB
    Splash["Splash screen<br/>(Three.js cube + 'Enter')"] --> Init["initDashboard()"]
    Init --> Poll["poll() every 3 s"]
    Poll -->|fetchSubmissions| Subs["submissions[]"]
    Poll -->|fetchDetail once per analysis| Cache["detailCache{prefix}"]
    Subs --> Menu["renderDocMenu()"]
    Subs --> WS["renderWorkspace()"]
    Cache --> WS
    WS --> Cov["Coverage cards ×4<br/>(DO, EPLI, FI, CR)"]
    WS --> Deck["Rule deck columns<br/>+ filter / search"]
    WS --> Pane["buildPdfPane()"]
    Pane --> Real["renderRealPdfPane()<br/>pdf.js canvas + fuzzy highlights"]
    Real --> Sel["Linked selection<br/>selectRule ⇄ selectSection"]
    Sel --> WS
```

Key mechanics:

- **State is a handful of module-level variables** (`submissions`,
  `detailCache`, `selectedPrefix`, `expandedModules`, `activeFilter`,
  `searchQuery`, `selectedRuleKey`, `selectedSectionId`,
  `sectionRuleFilter`, plus PDF render bookkeeping). `renderWorkspace()`
  rebuilds the panel `innerHTML` from state; it is called on every poll tick,
  so it explicitly preserves search-box focus/caret and which `<details>`
  were open.
- **Fixed module ordering is part of the contract.** `coverage[0..3]` map
  positionally to `MODULES = [DO, EPLI, FI, CR]`; rule cards are assigned to a
  column by the flag ID prefix (`DO-`, `EPLI-`, `FI-`, `CR-`). A rule heading
  without a recognizable ID will not appear in any column.
- **Detail is fetched once per submission** (and only once an analysis
  exists, so an empty pending result is never cached). The cache is not
  invalidated afterwards (see limitations).
- **Evidence model.** `collectSections()` extracts `(Page …)` from every
  quote, then de-duplicates quotes by *(page, normalized text)* into
  "sections" shared by every rule that cites the same passage. That one model
  drives both directions: selecting a rule highlights all its passages;
  selecting a passage filters the deck to the rules citing it.
- **Fuzzy highlighting.** For each section the page's pdf.js text items are
  split into per-word boxes, and a sliding window (70–130 % of the quote's
  length) is scored by normalized word overlap; ≥ 0.55 is accepted. Matched
  words are grouped into one rectangle per text line. LLM-transcribed quotes
  drift (smart quotes, hyphenation, whitespace), so exact substring match
  would miss real hits. A miss is not an error: the rule card's "Jump to Page"
  still scrolls to the correct page. Image-only/scanned PDFs have no text
  layer and therefore no pinpoint highlights (OCR is out of scope for the POC).
- **Zoom is pure CSS.** Pages are rasterized once at 2× density at
  fit-to-width scale; +/- only changes a `transform: scale()`.
- **Render-loop guards** (`pdfPaneRenderedPrefix`, `pdfPaneLoadingPrefix`,
  `pdfPaneErroredPrefix`, `pdfRenderToken`) stop the 3-second poll from
  restarting an in-flight, failed, or already-finished render.
- **Cube loader/splash.** A Three.js 3×3×3 cube (the logo) built by
  `createCubeEngine(canvas)`, animated with GSAP; used for the splash and as
  the transition between two submissions (it runs while real data loads).

## 8. Deployment & operations (current POC)

| Concern | Current state |
|---|---|
| Run | `node server/server.js` or `python server-python/server.py`; open `http://localhost:5175`. No install step for either |
| Process model | Single process, single machine; read-only on the data folders |
| Data location | Local, OneDrive-synced folders (sync client = transport) |
| Auth | None. Both servers listen on all interfaces and serve PDFs and analyses to anyone who can reach the port |
| Scale | One reviewer at a time; no queue, no storage layer |
| Observability | Python handler suppresses request logs; Node logs only the start-up line |
| External runtime dependencies | `three.js` r128 and `gsap` 3.12.2 from cdnjs, and Google Fonts. pdf.js is vendored. If the cdnjs scripts are blocked, the page throws `THREE is not defined` at start-up and the *Enter* button does nothing (verified) |

## 9. Path to production (from the repo's architecture/plan decks)

The decks (`coverageiq-architecture.html`, `coverageiq-production-plan.html`)
describe replacing only the *transport*, not the review logic or the output
contract:

| Layer | POC (today) | Production MVP (proposed default) |
|---|---|---|
| Intake | Person drops PDF / Copilot upload | Repository watcher → Azure Event Grid → Blob Storage |
| Decoupling | none | Azure Service Bus queue |
| Compute | Copilot agent | Container Apps worker pool; text extraction + OCR fallback; loads versioned skill library |
| Model | Copilot's model | Azure OpenAI by default, behind a pluggable interface |
| Results | Markdown in OneDrive | Cosmos DB (queryable, historical) |
| API/Frontend | Local server polling folders | API layer with *the same contract the frontend already speaks*; UI unchanged or embedded in Teams/SharePoint |
| Identity/telemetry | none | Azure AD SSO; Azure Monitor with per-rule telemetry |

The "dashed = swappable" design means each layer has non-Azure equivalents
(SQS/RabbitMQ, Fargate/Kubernetes, Anthropic/OpenAI endpoints,
PostgreSQL/DynamoDB). The rule library grows through an *Engage → Learn →
Co-author → Test → Deploy* loop between forward-deployed engineers and
coverage SMEs rather than model training; the deck's explicit
recommendation is **not** to train a custom model now.

## 10. Where to change what

| If you need to… | Change |
|---|---|
| Add or edit a coverage rule | Add `skills/rules/<id>-<slug>/SKILL.md` (see [AGENT_AND_SKILLS.md](AGENT_AND_SKILLS.md)); upload to the agent. The app needs **no** change as long as the ID prefix is `DO-`, `EPLI-`, `FI-` or `CR-` |
| Add a new coverage family | New rule-ID prefix in the skills + gating table in `AGENT_SYSTEM_INSTRUCTIONS.md` and `RULE-000`; add an entry to `MODULES` in `index.html`; RULE-000 must emit the new module's `###` subsection in the same position |
| Change the output format | `AGENT_SYSTEM_INSTRUCTIONS.md` **and** both parser files, together; keep the JSON contract in [DATA_CONTRACTS.md](DATA_CONTRACTS.md) |
| Point at real folders | `config.js`/`config.py` swap, or `COVERAGEIQ_INPUT_DIR` / `COVERAGEIQ_OUTPUT_DIR` |
| Change polling | `POLL_INTERVAL_MS` in `index.html` (client) — and `config.*` if you also want the server value kept in step |
