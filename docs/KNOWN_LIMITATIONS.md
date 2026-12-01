# CoverageIQ — Known Limitations & Review Notes

Everything below was found by reading the code and, where marked
**(verified)**, reproduced against the running app. None of these were changed
as part of the documentation work; they are listed so the next person knows
what is intentional POC scope and what is a genuine rough edge.

## Declared POC scope (already acknowledged in the repo)

| Item | Detail |
|---|---|
| Manual PDF placement | Copilot's automatic copy into `input/` was unreliable, so a person places it. The viewer is unaffected |
| No database / queue / auth | Markdown files are the data layer; single local process |
| Polling instead of file-watching | 3 s interval; chosen for simplicity |
| Scanned PDFs | No text layer ⇒ no pinpoint highlight (page-level jump still works). OCR is Phase 2 |
| Priority/severity tagging | Prototyped once, not a confirmed requirement |
| FI / CR rule families | Classified by RULE-000 and wired through the UI, but no `FI-*` / `CR-*` rules are authored yet |

## Operational risks

1. **No authentication, bound to all interfaces.** Both servers listen on every
   network interface and serve every policy PDF and analysis to anyone who can
   reach the port. For real customer documents, bind to `127.0.0.1` (or put the
   app behind SSO — the production plan assumes Azure AD) before sharing a
   machine or network.
2. **three.js, GSAP and Google Fonts still load from CDNs. (verified)** Only
   pdf.js is vendored. With `cdnjs.cloudflare.com` blocked, the page throws
   `ReferenceError: THREE is not defined` during start-up of the single
   classic script, so no handler is attached and **Enter CoverageIQ does
   nothing**. This is the same class of network problem that caused the
   infinite PDF-reload bug fixed in commit `333c8b3`; vendoring these two
   libraries (and fonts) would complete that fix.
3. **Unescaped HTML.** Analysis text (finding, recommendation, reasoning,
   quotes, module names) and file names are interpolated into `innerHTML`
   template strings without escaping. A quote containing `<…>` renders as
   markup. The content is agent-generated and from a trusted folder today, but a
   production deployment that ingests documents from outside should escape or
   sanitize.
4. **Client cache is never invalidated.** `detailCache[prefix]` is filled once
   and the poll only fetches detail when the prefix isn't cached. If an
   analysis file is overwritten (e.g. the agent re-runs and rewrites the same
   `{prefix}_…_analysis.md`) the open page keeps showing the old result until
   the browser is reloaded. New submissions and the pending → ready transition
   *do* update.
5. **The scanner picks one file per prefix.** Two outputs for the same prefix
   (e.g. a re-run saved under a slightly different name) — whichever the OS
   lists last wins; the other is invisible.
6. **OneDrive sync latency/conflicts are outside the app's view.** The app sees
   only the local mirror; a file still syncing (or a partially written `.md`)
   can briefly parse as an incomplete analysis. The server does not check file
   stability.

## Contract fragilities (see [DATA_CONTRACTS.md](DATA_CONTRACTS.md))

- **Positional module mapping (verified at parser level).** The UI assumes
  `coverage[0..3]` = DO, EPLI, FI, CR. A snapshot with a missing or reordered
  module mislabels cards. The system prompt requires all four, in order.
- **ID-prefix routing.** A rule section without an `ABC-123`-style ID is
  parsed but never displayed in a column.
- **Preamble text becomes a flag (verified).** Any text before the first `##`
  parses as a bogus `manual-review` flag.
- **Single-line fields only.** Multi-line Finding/Reasoning text is truncated
  to the first line by the parser (verified). The agent prompt asks for
  single-line fields, but nothing enforces it.
- **`Page unknown` / missing citation** disables highlighting and the
  "Jump to Page" link for that quote. The prompt asks the agent to cite the
  schedule/section pages instead, but sample outputs `004`–`007` still use
  `(Page unknown)` for some absence findings (`008` uses none).
- **Evidence page ranges** use only the first page as the highlight target.

## Behavioral inconsistencies worth knowing

| Where | Observation |
|---|---|
| Backend parity | The README previously claimed the Python port returns "byte-identical JSON" (now reworded). It is **semantically identical but not byte-identical**: Python's `json.dumps` escapes non-ASCII (`—` → `—`). Decoded, the payloads are equal for every sample file (verified). `ensure_ascii=False` would make them byte-identical |
| `POLL_INTERVAL_MS` | Defined in both `config` files and again in `index.html`; the server value is never sent to or used by the client |
| Node static serving | Uses the raw `req.url`, so any request with a query string (`/?v=1`, `/index.html?v=1`) 404s **(verified)**; Python parses the path first. Node's MIME table has no `.json/.png/.ico` entries (falls back to `application/octet-stream`) |
| Older docs | `CoverageIQ-UI-README.md` still describes the earlier Met / Not Met flag schema (`original`/`replacement`/`explanation`), the placeholder PDF pane and the earlier mockups; the current schema is PASS / OPTIMIZATION / MANUAL_REVIEW with RULE-000 (see [DATA_CONTRACTS.md](DATA_CONTRACTS.md)). The top-level `README.md`'s "not wired up" section was updated alongside these docs. The code and `skills/` are the current truth |
| Terminology | The repo says "M365 Copilot" / "Copilot Cowork"; the intended host is a Copilot Studio agent. The skill files are in the Agent Skills format either way |
| Historical files | `skills/demo_skills.md`, `skills/demo_skills_addl`, `skills/demo_skill_addl_addl.md` are early rule drafts superseded by `skills/rules/*/SKILL.md`; `coverageiq-mockup-v4.html` and `coverageiq-prototype-2026.html` are design precursors, not served by the app |
| Sample PDFs | `004_*.pdf` and `005_*.pdf` are placeholder stubs; the PDF pane reports "PDF couldn't be rendered" for them (expected) |
| Page-load cost | `renderWorkspace()` rebuilds the DOM every 3 s. Fine for the current volume; the PDF render itself is guarded and runs once per submission |

## Quality gaps

- **No automated tests** for the parser, scanner or API. The parser is a pure
  function with a well-defined contract and would be the cheapest, highest-value
  place to start (fixtures: the five sample `.md` files).
- **Two implementations to keep in sync** (Node and Python). A shared set of
  fixture-based tests run against both would protect the parity promise.
- **No rule-version stamping in output.** The production plan describes an
  audit trail ("every result records which rule version produced it"); the
  current analysis format has no field for it.
- **Rule validation is manual.** Skills are validated by running them against
  specimen policies; there is no regression corpus in the repo beyond the
  sample outputs.

## Suggested next steps (not done here)

1. Vendor three.js / GSAP / fonts so the app has zero external runtime
   dependencies.
2. Bind to `127.0.0.1` by default; add an opt-in flag for network exposure.
3. Escape interpolated text in the frontend (or use `textContent`).
4. Invalidate `detailCache` using a modified-time/ETag from the server.
5. Add parser fixture tests and run them against both backends.
6. Ship a stability check (size/mtime unchanged across two polls) before
   parsing an analysis file that OneDrive may still be writing.
