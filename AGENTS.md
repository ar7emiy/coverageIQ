# AGENTS.md

Orientation for AI coding agents (and the humans steering them) working in
this repository. Read this first; it tells you what to open next so you do
not have to scan the whole tree. If your tool reads instructions from a
different file name, point that file here.

## What this is

CoverageIQ checks commercial insurance policies (D&O, EPLI, Fiduciary,
Crime) against a set of coverage rules and shows the findings next to the
PDF with highlighted evidence. The repo holds **two independent
implementations of the same product** that share the rule definitions and
the analysis file format:

| | POC (original) | Platform (`platform/`) |
|---|---|---|
| Who analyzes the PDF | An external Copilot Studio agent, configured with `skills/` | A built-in agent pipeline calling Azure OpenAI, reading the same `skills/` |
| How files arrive | Agent writes `NNN_<name>_analysis.md` to OneDrive via an MCP write tool; OneDrive syncs to local folders | User uploads in the UI; files live on a volume (`$DATA_DIR`) |
| Server | `server/` (Node, no deps) or `server-python/` (stdlib), interchangeable | `platform/backend` (Fastify, TypeScript) |
| UI | `public/index.html` (single file) | `platform/web` (Angular 22) |
| Packaging | Run locally | One Docker image; compose + Kubernetes manifests |

Ask your user which one a task concerns if it is not obvious. Most new
development is expected in `platform/`; the POC is kept as the reference
implementation and should not be changed casually.

## Where to look

| You need… | Open |
|---|---|
| POC architecture, data flow, the Copilot/OneDrive design | `docs/README.md` (index), `docs/ARCHITECTURE.md` |
| The analysis markdown format and filename rules (the contract) | `docs/DATA_CONTRACTS.md` |
| How rules/skills are written and how RULE-000 gates them | `docs/AGENT_AND_SKILLS.md`, `skills/RULE_TEMPLATE.md` |
| POC function-by-function reference | `docs/CODE_REFERENCE.md` |
| Known POC bugs and limitations | `docs/KNOWN_LIMITATIONS.md` |
| Platform overview and commands | `platform/README.md` |
| Platform architecture, API routes, storage, roles | `platform/docs/architecture.md` |
| Extraction, OCR, prompts, evidence verification | `platform/docs/analysis-pipeline.md` |
| Every environment variable | `platform/docs/configuration.md`, `platform/.env.example` |
| Docker / Kubernetes / Azure / AWS / GCP | `platform/docs/deployment.md` |
| Original UI requirements | `CoverageIQ-UI-README.md` |

The `coverageiq-*.html` files at the root are standalone presentation pages
(architecture diagrams, mockups, production plan). They are not part of
either app; open them in a browser, don't refactor them.

## Code map

```
skills/                      Rule definitions (shared by Copilot agent AND platform)
  AGENT_SYSTEM_INSTRUCTIONS.md   system prompt / analysis guidance
  RULE_TEMPLATE.md               how to write a rule
  rules/<slug>/SKILL.md          one rule per folder; rule-000-* is classification
  demo_skills*.md                early free-text drafts of rules; not loaded by anything
server/                      POC Node server: config.js, fileScanner.js, parseAnalysis.js, server.js
server-python/               POC Python twin of server/ (keep the two in step)
public/index.html            POC UI: HTML + CSS + JS in one file; pdf.js vendored in public/vendor/
test_coverageIQ_data/        Sample PDFs (input/) and analyses (output/); also test fixtures
docs/                        POC documentation
platform/
  shared/src/                Contract shared by backend + web: types, parser, renderer,
                             citations, sections, highlight matching
  backend/src/
    config.ts                env vars -> Config
    pdf/extract.ts           poppler text extraction, scanned-page OCR
    agent/skills.ts          loads skills/ into guidance + rules
    agent/prompts.ts         JSON schemas and prompt text
    agent/llm.ts             Azure OpenAI / OpenAI-compatible provider
    agent/mock.ts            demo-mode provider (no credentials)
    agent/verify.ts          checks every quote against the extracted text
    agent/pipeline.ts        RULE-000 -> gated rules -> markdown
    jobs/                    processor + in-process or BullMQ queue
    storage/store.ts         $DATA_DIR input/ output/ jobs/
    api/app.ts               HTTP routes, auth, static SPA
    main.ts                  ROLE=all|api|worker wiring
  backend/test/              node:test suites (see below)
  web/src/app/               Angular: store.ts (signals state), api.service.ts,
                             workspace.component.* (rule deck), pdf-pane.component.ts,
                             cube-engine.ts (three.js loader), app.*
  web/src/styles/coverageiq.css  copied verbatim from public/index.html
  Dockerfile, docker-compose*.yml, deploy/kubernetes/
```

## Commands

POC (no install needed; serves `test_coverageIQ_data/` on port 5175):

```bash
node server/server.js                 # or: npm start
python server-python/server.py        # equivalent Python server
# point at other folders: COVERAGEIQ_INPUT_DIR=... COVERAGEIQ_OUTPUT_DIR=...
```

Platform (Node 22+; `poppler-utils` must be installed for extraction/tests):

```bash
cd platform
npm ci
npm test                    # builds shared, runs all backend tests (~41, should all pass)
npm run build               # shared -> backend -> web
npm run dev                 # backend on :8080 with reload (serves web build if present)
npm start -w web            # Angular dev server on :4200, proxies /api to :8080
npx tsc -p backend/tsconfig.json --noEmit   # quick typecheck
```

Docker (build context is the repo root because the image copies `skills/`):

```bash
docker build -f platform/Dockerfile -t coverageiq .
docker build -f platform/Dockerfile --target test .     # runs the tests in the build
docker run --rm -p 8080:8080 -v coverageiq-data:/data coverageiq
```

With no AI settings the platform runs in **demo mode** (keyword matching,
every rule `MANUAL_REVIEW`, banner in the UI). That is enough to exercise
the whole flow. Real analysis needs `AZURE_OPENAI_ENDPOINT` +
`AZURE_OPENAI_DEPLOYMENT` (+ key or Entra ID); see
`platform/.env.example`.

## Contracts you must not break

These are relied on by code you cannot see from any single file:

1. **File pairing.** PDFs are `NNN_<name>.pdf`, analyses
   `NNN_<name>_analysis.md`; the numeric prefix is the join key
   (`^(\d+)_(.+)\.pdf$`, `^(\d+)_(.+)_analysis\.md$`). The Copilot agent, the
   POC servers and the platform store all assume this.
2. **Analysis markdown format.** `## RULE-000 — Coverage Classification`
   with four `###` modules in the order DO, EPLI, FI, CR, then one
   `## <ID> — <Name>` section per rule with `Status`, `Confidence`,
   `Finding`, `Recommendation`, `Evidence (Label): "quote" (Page n, …)` and
   `Reasoning` lines. Full spec: `docs/DATA_CONTRACTS.md`. The parser exists
   three times and they must agree: `server/parseAnalysis.js`,
   `server-python/parse_analysis.py`, `platform/shared/src/parser.ts`.
   The platform renderer (`platform/shared/src/renderer.ts`) must produce
   output the POC parser reads.
3. **Page numbers are physical** (nth page of the file, as pdf.js counts),
   not the policy's printed page labels. Highlighting depends on it.
4. **`skills/` is shared with the live Copilot Studio agent.** A change there
   changes production analysis for both systems. Rule files must stay named
   `SKILL.md`, with YAML frontmatter whose `name` equals the folder name
   (see `skills/RULE_TEMPLATE.md`). The rule family is the ID prefix
   (`DO-`, `EPLI-`, `FI-`, `CR-`); RULE-000's classification gates which
   families run.
5. **Highlight matching parity.** `platform/shared/src/highlight.ts` is a
   port of functions inside `public/index.html`;
   `platform/backend/test/view.test.ts` extracts the originals from that
   HTML and compares. If you change one, change both or the test fails.

## Tests and what they protect

`platform/backend/test/` (run with `npm test` in `platform/`):

| File | Covers |
|---|---|
| `contract.test.ts` | Platform parser == POC parser on every sample; renderer round-trip; citation parsing |
| `agent.test.ts` | Skills loading, evidence verification, rule gating, retries, size limits |
| `pdf.test.ts` | Extraction on the sample PDFs, OCR path, damaged PDF, page limit |
| `api.test.ts` | Upload -> analysis -> fetch end to end (demo provider), errors, auth, SPA fallback |
| `azure-provider.test.ts` | Azure OpenAI request shape against a local fake endpoint (no real Azure call) |
| `view.test.ts` | Viewer helpers vs. the POC's functions in `public/index.html` |

Tests read `skills/`, `test_coverageIQ_data/`, `server/parseAnalysis.js` and
`public/index.html` from the repo, so changes there can break platform
tests. Tests must not write into `test_coverageIQ_data/`.

There are no automated tests for the POC or for the Angular UI. To check UI
changes, build and run the platform and drive it in a browser (Playwright is
fine); the sample `008_DO_Policy_Wordings.pdf` exercises the most highlights.

## Common tasks

- **Add or change a rule:** copy `skills/RULE_TEMPLATE.md` to
  `skills/rules/<family>-NNN-<slug>/SKILL.md`. No code change; the platform
  picks it up on restart (re-run analysis in the UI to apply it). The
  Copilot agent needs the skill re-uploaded separately.
- **Add a coverage family** (beyond DO/EPLI/FI/CR): `MODULE_ORDER` in
  `platform/shared/src/contracts.ts`, RULE-000's skill, the POC parser(s)
  and `public/index.html` all hard-code the four modules. Treat as a
  cross-cutting change.
- **Change the AI provider or prompts:** `platform/backend/src/agent/llm.ts`
  and `prompts.ts`; schemas are strict JSON schema, so every property must
  be required (use `null` for optional values).
- **Change limits/timeouts:** add to `config.ts`, `.env.example` and
  `platform/docs/configuration.md` together.
- **UI behaviour:** state lives in `platform/web/src/app/store.ts`
  (signals); the app is zoneless, so update signals rather than mutating
  objects in place.

## Gotchas

- The Angular build copies the pdf.js worker into `web/public/pdfjs/` in a
  `prebuild`/`prestart` step; that folder is generated, not source.
- The web app uses the XHR `HttpClient` backend (not `withFetch`) on
  purpose: upload progress events need it.
- `pdftotext` is run without `-layout` so sentences stay contiguous for
  quoting; don't "fix" that.
- `ROLE=all` uses an in-process queue: run **one** replica. Multiple replicas
  need `ROLE=api` + `ROLE=worker`, Redis and a shared RWX volume.
- `server/` and `server-python/` are deliberate twins; a fix in one usually
  belongs in the other.
- `public/vendor/**` is vendored minified pdf.js; don't edit or reformat it.
- `docs/KNOWN_LIMITATIONS.md` lists open POC issues (no auth, unescaped
  HTML, etc.); they were documented, not fixed.

## Guardrails

- Never commit secrets: API keys go in environment variables / the
  platform's secret store; `.env` is git-ignored.
- Don't regenerate or hand-edit the sample analyses in
  `test_coverageIQ_data/output/` unless the task is about them; tests and
  docs reference their content.
- Keep the POC and the platform independent: the platform must not import
  from `server/` or `public/` at runtime (tests read them only to check
  parity).
- When a change touches a contract above, update the docs listed next to it
  in the same change.
