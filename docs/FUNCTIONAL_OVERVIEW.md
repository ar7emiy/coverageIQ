# CoverageIQ — Functional Overview

> Audience: product owners, SMEs, brokers, and anyone who needs to know what
> the system does and how a person uses it. For how it is built see
> [ARCHITECTURE.md](ARCHITECTURE.md).

![CoverageIQ UI showing the coverage snapshot, rule deck and highlighted source PDF](images/ui-overview.png)

*The viewer with sample submission `008_DO_Policy_Wordings`: coverage
snapshot on top, D&O rule cards below, and the source PDF on the right with
the cited passages highlighted.*

## 1. What CoverageIQ does

Given a D&O / management-liability **policy or quote (PDF)**, CoverageIQ:

1. **Classifies** which coverage modules the document actually *provides* —
   Private Company D&O, Employment Practices Liability (EPLI), Fiduciary
   Liability, Crime — independently, with limit, retention, premium structure,
   confidence and cited evidence (**RULE-000, the "Coverage Snapshot"**).
2. **Evaluates** the document against SME-authored rules, but **only for the
   modules that are present** (currently 8 D&O rules and 5 EPLI rules).
3. **Reports** each rule as one of three outcomes, always with quoted
   evidence and a page number:

   | Outcome | Meaning | Shown as |
   |---|---|---|
   | **PASS** | The policy already meets the standard | green badge, no recommendation |
   | **OPTIMIZATION** | A gap or improvement opportunity ("ask the carrier for…") | red/rust badge, with a Recommendation |
   | **MANUAL_REVIEW** | The system could not reliably decide; a person must look | amber badge, with the reason |

4. **Shows** all of it in a web dashboard next to the source PDF, with
   click-through between a finding and the exact policy language behind it.

The product's job is *what can be improved*, not document intake. It is a
**results viewer**: the broker never uploads to this UI.

### What it deliberately does not do

- It never proposes replacement policy wording (no redlines) — only findings,
  recommendations, evidence and reasoning.
- It never guesses; uncertainty becomes `MANUAL_REVIEW`.
- It does not decide what "good coverage" is: SMEs define the standards,
  forward-deployed engineers encode them as rules, the model only applies
  them consistently.
- It does not store anything (no database); the analysis files are the record.

## 2. The user journey

| Step | Who/what | What happens |
|---|---|---|
| 1 | Broker | Has a policy PDF named `{prefix}_{name}.pdf`, e.g. `004_Beacon_Robotics_DO_Renewal.pdf`. In the POC the PDF is placed in the `input` folder by a person |
| 2 | Broker → Copilot agent | Attaches the PDF in Copilot chat and supplies the Destination Folder ID |
| 3 | Copilot agent | Runs RULE-000, then every rule in each PRESENT family; assembles one markdown analysis |
| 4 | Copilot agent → OneDrive | Writes `{prefix}_{name}_analysis.md` into the output folder through the OneDrive MCP write procedure; replies in chat with a short summary (not the document) |
| 5 | OneDrive sync | The files appear in the local synced `input`/`output` folders |
| 6 | CoverageIQ | Within ~3 s the submission appears (or flips from "Analysis pending" to ready) in the dropdown — no refresh, no upload |
| 7 | Broker | Reads coverage classification, expands a module, reads findings, clicks evidence to see the highlighted clause in the PDF, acts on the flagged gaps |

Chat summary (in Copilot) and dashboard (here) are triggered by the same
event but are intentionally decoupled; there is no technical dependency
between them.

## 3. Screens, states and interactions

### 3.1 Splash

A rotating 3×3×3 cube (the logo) and an **Enter CoverageIQ** button. Clicking
it plays a short boot animation while the dashboard initializes in the
background.

### 3.2 Submission switcher (top bar)

A dropdown capsule listing **every** submission, latest (highest prefix)
first. Nothing is disabled. Tags show what is missing:

| Tag | Condition |
|---|---|
| *(none)* | PDF and analysis both present |
| **Analysis pending** | PDF present, analysis not yet written |
| **Source PDF unavailable** | Analysis present, PDF missing |

On first load the latest submission is selected. Switching between two
submissions plays the cube transition while the data loads. If the selected
submission disappears from disk, the app falls back to the newest remaining
one (or the Waiting state).

### 3.3 Workspace states

| State | Condition | Shown |
|---|---|---|
| **Waiting** | No files in either folder | "Waiting for a submission — drop a D&O policy into Copilot…" |
| **Analysis pending** | PDF but no analysis | "Analysis in progress" and the PDF in the browser's native viewer |
| **Ready** | Analysis exists | Coverage Classification + Evaluated Skill Rules + PDF pane |
| **Source unavailable** | Analysis but no PDF | Findings as normal; PDF pane explains the source was not found |

### 3.4 Coverage Classification (RULE-000 snapshot)

Four compact cards, always in this order: **DO, EPLI, FI, CR**. Each shows
the module name and a status tag — *Present*, *Not Present* or *Manual
Review*. Its **Details** drawer shows:

- headline metric — limit and retention for Present ("$2,000,000 · $25,000
  retention"), "Not Purchased" for Not Present, or "Requires manual review";
- rule-outcome counts for that module (e.g. `2 Opt · 1 Rev · 1 Pass`, or
  "0 Rules — Ineligible" for a Not Present module);
- the first piece of cited evidence with its page.

Clicking a card header expands that module's column in the rule deck below.

### 3.5 Evaluated Skill Rules (the "deck")

A four-column accordion — one column per module. One column is expanded at a
time; the others collapse to a vertical strip showing outcome counts. Inside
a column, cards are sorted **issues first**: Optimization → Manual Review →
Pass. Each card shows:

- rule ID and name, with a status badge;
- **Finding** (what was identified);
- **Recommendation** (OPTIMIZATION only);
- one box per **Evidence** quote with a *Jump to Page N →* link;
- **Reasoning** and **Confidence**.

Columns for modules that are not Present show an explanatory empty state
instead of rules ("Rules were skipped … this module wasn't purchased" or
"RULE-000 couldn't reliably classify this module, so its rules did not run").

Toolbar controls:

| Control | Behavior |
|---|---|
| Filter pills — All / Optimization (n) / Manual Review (n) / Pass (n) | Show only cards with that outcome |
| "Filter rules…" search | Case-insensitive match across all text on a card |
| **Reset Deck** | Collapses columns, clears filter, search and selection |

### 3.6 Policy PDF pane

Toggled by the **Policy PDF** button; opens as a split view on the right
(drag the left edge to resize; below ~1100 px the deck stacks). It renders the
real PDF with pdf.js and overlays highlights on every cited passage:

- **Rule → PDF.** Click a rule card: its passages are highlighted, all others
  dim, and the pane scrolls to the first one.
- **PDF → rule.** Click a highlighted passage: other passages dim and the deck
  is filtered to the rule(s) that cite it (a banner offers **Clear**). Passages
  cited by RULE-000 only are noted as "supports coverage classification only".
- **Jump to Page N →** inside a card scrolls to the passage (or, if the text
  could not be located, to the page).
- **Zoom** − / + (50 %–400 %, applied instantly) and drag-to-resize.

Highlight matching is fuzzy on purpose (quotes are transcribed by an LLM and
drift from the PDF text). If the PDF cannot be rendered within 20 s the pane
shows a stable error with **Retry →** instead of reloading forever. Scanned,
image-only PDFs have no text layer, so they get page-level navigation but no
pinpoint highlight.

### 3.7 Liveness

The page polls every 3 s. A pending submission that gets its analysis flips
to Ready by itself; typed search text and open Detail drawers survive the
refresh.

## 4. How findings are decided (rule behavior, summarized)

All rules inherit the same principles from the agent's system prompt:

- **Read like an underwriter, not a keyword matcher.** Search for the
  coverage *mechanism* under any carrier naming, in any structural location
  (declarations line, coverage part, endorsement schedule, separate attached
  form). "Not identified" is only reliable after that broader search.
- **OPTIMIZATION means "I looked thoroughly and it isn't there" — never "I
  didn't recognize the wording."** Doubt belongs in MANUAL_REVIEW.
- **A missing declarations page or schedule is not blanket uncertainty.** It
  excuses only the facts it would have supplied (usually dollar amounts), not
  conclusions the wording already answers on its own terms (e.g. a complete
  numbered Exclusions list with no antitrust item is a reliable "none").
  MANUAL_REVIEW is reserved for when the wording itself points to a missing
  endorsement/schedule or is genuinely ambiguous.
- **Premium count ≠ coverage count.** A single combined premium never implies
  one module or all modules.

### Rule catalog

| Rule | Module | Checks | Standard / trigger for OPTIMIZATION |
|---|---|---|---|
| **RULE-000** | all | Which of D&O / EPLI / Fiduciary / Crime is actually provided | (classification, not a finding) gates everything below |
| **DO-001** Additional Side A | D&O | Dedicated/extra Side A limit (often sold as Side A DIC, excess Side A, non-indemnifiable loss, IDL) | None or < **$1,000,000** |
| **DO-002** IVI / Bankruptcy carve-back | D&O | Insured-vs-Insured exclusion and whether it carves back trustee / receiver / creditors' committee claims | IVI found but no carve-back; or IVI not found after a reliable review |
| **DO-003** Antitrust | D&O | Antitrust exclusion and any restoration (carve-back, defense-cost sublimit, full limit) | Exclusion with no restoration |
| **DO-004** BI/PD / emotional distress | D&O | BI/PD exclusion and an emotional-distress carve-back | BI/PD exclusion without the carve-back |
| **DO-005** Pollution exclusion | D&O | Operative pollution exclusion (after modifying endorsements) | Exclusion remains in effect |
| **DO-006** Nuclear / radioactive exclusion | D&O | Operative nuclear exclusion | Exclusion remains in effect |
| **DO-007** TCPA / communications exclusion | D&O | Operative TCPA/unsolicited-communications exclusion | Exclusion remains in effect |
| **DO-008** Crisis costs | D&O | Crisis (event) cost coverage and limit | None or < **$25,000** (target $25–50k) |
| **EPLI-001** Wage & Hour / FLSA | EPLI | W&H coverage or defense-cost sublimit | None or < **$150,000** (ask $150–250k) |
| **EPLI-002** BIPA / biometric | EPLI | Biometric exclusion and restored coverage | Exclusion unrestored or restored < **$50,000** |
| **EPLI-003** Third-party EPLI | EPLI | Coverage for non-employee claimants | Not provided or excluded (no dollar threshold) |
| **EPLI-004** Independent contractors | EPLI | "Employee" definition includes contractors and nothing later removes it | Not included, or removed/restricted |
| **EPLI-005** Workplace violence | EPLI | Workplace-violence coverage and limit | None or < **$150,000** (ask $250k sublimit) |

Fiduciary (`FI-*`) and Crime (`CR-*`) are recognised and classified by
RULE-000 and have UI columns and gating, but **no FI/CR rules have been
authored yet** (their columns show "No rules evaluated" when present).
Full per-rule detail lives in `skills/rules/*/SKILL.md`; authoring guidance
is in [AGENT_AND_SKILLS.md](AGENT_AND_SKILLS.md).

## 5. Worked examples (shipped sample data)

| Submission | What it shows |
|---|---|
| `004_Beacon_Robotics_DO_Renewal` | Small illustrative file with one result of each type: DO-001 PASS, DO-002 OPTIMIZATION, DO-003 MANUAL_REVIEW (endorsement referenced but not attached), DO-004 PASS. The PDF is a placeholder stub, so the PDF pane will show a render error |
| `005_Nimbus_Tech_DO_Quote` (and an identical `006_…` analysis with no PDF) | Four D&O rules (DO-001 OPTIMIZATION, DO-002 PASS, DO-003 PASS, DO-004 OPTIMIZATION); the PDF is a placeholder stub. `006` (analysis only) demonstrates the **Source PDF unavailable** state |
| `007_BHSI_DO_Policy_2014` | Real specimen wording (no declarations page) — D&O Present with limits "Not Stated"; RULE-000 plus DO-001…DO-008; DO-005/006/008 OPTIMIZATION, DO-001/003 MANUAL_REVIEW |
| `008_DO_Policy_Wordings` | Real wording; DO-001/005/006/008 OPTIMIZATION, DO-002/003/004/007 PASS (see screenshot) |

In all sample files EPLI, Fiduciary and Crime classify as `NOT_PRESENT`, so
only `DO-*` rules appear.
