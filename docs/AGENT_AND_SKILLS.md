# CoverageIQ — The Copilot Agent, Its System Instructions and the Skill Library

> Audience: whoever configures the Copilot agent or authors rules (SMEs and
> forward-deployed engineers). This is the **reviewer half** of the system.
> Everything here lives under `skills/` and is consumed by Microsoft's
> tooling, not executed by this repository's code.

## 1. How the pieces are used in the agent

```mermaid
flowchart TB
    subgraph Agent["Copilot agent (configured in Microsoft's tooling)"]
        SI["System instructions<br/>= skills/AGENT_SYSTEM_INSTRUCTIONS.md<br/>(pasted in)"]
        SK["Skills<br/>= skills/rules/*/SKILL.md<br/>(each uploaded as an Agent Skill)"]
        MCP["OneDrive MCP write tool"]
    end
    PDF["Policy PDF<br/>NNN_name.pdf + Destination Folder ID"] --> Agent
    SI -->|"1. RULE-000 first"| R0["rule-000-coverage-classification"]
    R0 -->|"gating table"| DO["DO-001 … DO-008<br/>(if D&O = PRESENT)"]
    R0 --> EP["EPLI-001 … EPLI-005<br/>(if EPLI = PRESENT)"]
    R0 -.->|"no rules yet"| FICR["FI-* / CR-*"]
    DO --> Doc["ONE analysis markdown"]
    EP --> Doc
    R0 --> Doc
    Doc -->|"write NNN_name_analysis.md"| MCP --> OD[("OneDrive output folder")]
```

| Artifact | Where it goes | What it contains |
|---|---|---|
| `skills/AGENT_SYSTEM_INSTRUCTIONS.md` | Pasted into the agent's system prompt | Orchestration, gating table, exact output format, filename rule, "read like an underwriter" principles. Intentionally says **nothing** about the web app, polling, folders' purpose or repo layout — the agent doesn't need that context |
| `skills/rules/<slug>/SKILL.md` | Uploaded one-by-one as skills | Rule intent, search concepts, decision steps, status logic, evidence requirements. Identified by YAML frontmatter, not filename (every file is literally `SKILL.md`) |
| `skills/RULE_TEMPLATE.md` | Reference only | Copy per new rule |
| `skills/demo_skills.md`, `demo_skills_addl`, `demo_skill_addl_addl.md` | Reference only | The **original plain-text drafts** of the rules (DO-001..003, DO-004 + RULE-000, DO-005..008 + EPLI-001..005). They have since been converted into `skills/rules/*/SKILL.md` and expanded; treat them as history, not as the source of truth |

## 2. The agent's contract (what the system prompt enforces)

### Inputs
- A policy PDF (any attachment mechanism) whose name begins `{digits}_`.
- A **Destination Folder ID** (asked for if absent) — the OneDrive folder the
  MCP write procedure saves into.

### Prefix handling
Read **only the leading digits up to the first `_`** and reuse them exactly.
Ignore anything the upload mechanism appended (e.g. `-1d1d935a`). **Never
compute, guess or increment a "next" prefix.** If the name has no leading
`{digits}_`, stop and ask. The rest of the filename may be tidied; only the
prefix must match for the web app to pair input and output.

### Procedure
1. Run **RULE-000** first (mandatory) — classify D&O, EPLI, Fiduciary,
   Crime each as `PRESENT` / `NOT_PRESENT` / `MANUAL_REVIEW`.
2. Apply the gating table:

   | RULE-000 result | Eligible family |
   |---|---|
   | D&O = PRESENT | `DO-*` |
   | EPLI = PRESENT | `EPLI-*` |
   | Fiduciary = PRESENT | `FI-*` |
   | Crime = PRESENT | `CR-*` |
   | NOT_PRESENT or MANUAL_REVIEW | family **does not run**; no sections produced |

3. Run every skill in each eligible family; one `##` section per skill.
4. Assemble one document: Coverage Snapshot first, then rule sections.
5. Name it `{prefix}_{filename}_analysis.md`; save to the Destination Folder;
   **confirm the save succeeded** (report failure honestly).
6. Reply in chat with a short plain-language summary (coverage identified,
   headline flags) — never paste the document.
7. **Never suggest replacement policy language.** Never guess → `MANUAL_REVIEW`.

### Output format (machine-parsed — see [DATA_CONTRACTS.md](DATA_CONTRACTS.md))

```
## RULE-000 — Coverage Classification

### Private Company D&O
Status: PRESENT | NOT_PRESENT | MANUAL_REVIEW
Confidence: High | Medium | Low
Limit: <amount>            (omit if not applicable)
Retention: <amount>        (omit if not applicable)
Premium: Coverage-Specific | Combined | Not Identified
Evidence: "<verbatim quote>" (Page <n>[, section])
### Employment Practices Liability (EPLI)      ← always all four, in this order
### Fiduciary Liability
### Crime

## <Skill ID> — <Skill Name>
Status: PASS | OPTIMIZATION | MANUAL_REVIEW
Confidence: High | Medium | Low

Finding: <PASS / OPTIMIZATION>
Recommendation: <OPTIMIZATION only>
Evidence: "<verbatim quote>" (Page <n>[, section])
Evidence (<Label>): "<quote>" (Page <n>)        ← repeatable, labeled when >1 passage
Reasoning: <OPTIMIZATION and MANUAL_REVIEW>
```

Hard rules the UI depends on: no text outside `##` sections; every Evidence
line ends with `(Page n)` (a range or `Page unknown` is tolerated but
`Page unknown` disables page navigation and highlighting — absence findings
should cite the declarations/schedule page or the sections reviewed);
heading is exactly `<ID> — <Name>`; four module subsections always present
and in order.

### Behavioral principles baked into the prompt
1. **Underwriter, not keyword matcher** — recognise the mechanism under any
   carrier label and in any structural location before concluding it is absent.
2. **Missing declarations/schedule ≠ blanket uncertainty** — it excuses only
   the facts it would have supplied (typically dollar amounts). Reserve
   `MANUAL_REVIEW` for wording that itself points to something missing or is
   genuinely ambiguous. (Added after two real specimen wordings were handled
   inconsistently for the same rule.)

## 3. Skill file anatomy (Copilot "Agent Skills" format)

```
skills/rules/do-005-pollution-exclusion/
└── SKILL.md
```

```markdown
---
name: do-005-pollution-exclusion          # kebab-case; MUST equal the folder name
description: Checks whether … Use when D&O coverage has been classified PRESENT by RULE-000, to flag …   # a trigger condition, < ~500 chars
---

# DO-005 — Pollution Exclusion
## Rule ID / Rule Name / Coverage Module / Rule Type
## Objective
## Search concepts / terminology     ← synonyms, real carrier wording, where it lives in a policy
## Decision steps                    ← locate → then evaluate (multi-step beats single-pass keyword match)
## Status logic                      ← 🟢 PASS · ⚠️ OPTIMIZATION (incl. exact Recommendation text) · 🟡 MANUAL_REVIEW
## Evidence & confidence requirements
## Notes
```

Constraints from the uploader: file must be named `SKILL.md`; `name` matches
`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`; keep under ~300 lines / ~5,000 tokens
(hard cap 1 MB). Existing rules run roughly 90–250 lines.

**The rule ID prefix is functional.** RULE-000's gating routes by prefix:
`DO-*`, `EPLI-*`, `FI-*`, `CR-*`. A new rule with a different prefix will
never be executed, and the web app would not place it in a column.

## 4. RULE-000 — Coverage Classification (the gatekeeper)

RULE-000 asks "what was actually **purchased/provided**?", not "what language
appears in the form". Key mechanics (`skills/rules/rule-000-…/SKILL.md`):

- **Mandatory full-document review** before finalizing; preliminary
  classifications may form but are reconciled at the end.
- **Evidence tiers** — Tier 1 conclusive (coverage + limit, explicit
  "included/purchased", coverage-specific premium/declarations, affirmative
  endorsement); Tier 2 strong supporting (retention, insuring agreement,
  sublimit…); Tier 3 incidental, **never sufficient alone** (Side A/B/C wording
  in a modular form, ERISA terms in exclusions, generic definitions).
- **Negative evidence is actively sought** ("Not Purchased", "$0", "Declined")
  and generally overrides incidental form language.
- **Combined-premium guardrail** — the number of premiums never determines
  the number of modules; report `Combined` and keep looking for
  coverage-specific evidence.
- **Retention handling** — differing retentions by module are a strong
  signal but must be tied to the module.
- **Conflicts** (e.g. declarations "EPLI — Not Purchased" vs. a later
  "EPLI Coverage Added" endorsement) are investigated; if irreconcilable →
  `MANUAL_REVIEW` with both quotes.
- **Never assume**: Side A/B/C ⇒ D&O purchased; employment definitions ⇒
  EPLI; ERISA wording ⇒ Fiduciary; a management-liability policy ⇒ all four;
  no evidence ⇒ definitely absent.
- **Confidence** High/Medium/Low; Low should generally resolve to
  `MANUAL_REVIEW`.

## 5. Rule library (current)

| Skill folder | ID | Summary |
|---|---|---|
| `rule-000-coverage-classification` | RULE-000 | Gatekeeper; four-module snapshot |
| `do-001-additional-side-a-coverage` | DO-001 | Additional Side A ≥ $1M (multi-step search; Side A DIC / excess / non-indemnifiable / IDL equivalents; ordinary Side A insuring agreement does **not** satisfy it) |
| `do-002-ivi-bankruptcy-carveback` | DO-002 | Locate IVI exclusion, then check for trustee/receiver/committee carve-back |
| `do-003-antitrust-coverage` | DO-003 | Antitrust exclusion and restoration |
| `do-004-bipd-emotional-distress` | DO-004 | BI/PD exclusion and emotional-distress carve-back (BI/PD exclusion alone is not an issue) |
| `do-005-pollution-exclusion` | DO-005 | Operative pollution exclusion → request removal |
| `do-006-nuclear-radioactive-exclusion` | DO-006 | Operative nuclear exclusion → request removal |
| `do-007-tcpa-communications-exclusion` | DO-007 | Operative TCPA exclusion → request removal |
| `do-008-crisis-costs` | DO-008 | Crisis costs ≥ $25k |
| `epli-001-wage-hour-flsa` | EPLI-001 | Wage & Hour/FLSA ≥ $150k |
| `epli-002-bipa-biometric` | EPLI-002 | BIPA exclusion offset by ≥ $50k |
| `epli-003-third-party-epli` | EPLI-003 | Third-party wrongful acts covered |
| `epli-004-independent-contractor` | EPLI-004 | Contractors in "Employee" and not later removed |
| `epli-005-workplace-violence` | EPLI-005 | Workplace violence ≥ $150k |

Typical decision shape for "exclusion" rules (DO-005/006/007): *locate the
exclusion → check modifying endorsements for deletion/replacement → decide if
it is still operative*. `PASS` = no operative exclusion after a reliable full
review; `OPTIMIZATION` = it remains in effect; `MANUAL_REVIEW` = can't tell
whether it operates or whether an unattached endorsement changes it.
Recommendation text is fixed per rule (e.g. "Consider requesting removal of
the Pollution Exclusion.") so output is consistent across documents.

## 6. Authoring a new rule

1. Copy `skills/RULE_TEMPLATE.md` to `skills/rules/<id>-<slug>/SKILL.md`; set
   frontmatter `name` = folder name, and write `description` as a *trigger
   condition*.
2. Pick the ID in the right family (`DO-`, `EPLI-`, `FI-`, `CR-`) and the next
   free number.
3. Ground the terminology in **how real carriers name the thing** and **where
   they place it**, not just rewordings of the rule title.
4. For anything beyond one lookup, spell out locate → evaluate steps.
5. Define PASS / OPTIMIZATION / MANUAL_REVIEW precisely; write the exact
   Recommendation text. Never include proposed policy wording.
6. Require quoted, page-cited evidence; use labeled evidence when citing two
   passages (`Evidence (Exclusion):` / `Evidence (Carve-Back):`).
7. Upload the skill to the agent, test against real policies (the repo's
   working practice is to validate against specimen wordings and quotes before
   merging into the shared library).
8. **No app change is needed** for a rule within an existing family. For a new
   family see the checklist at the end of [ARCHITECTURE.md](ARCHITECTURE.md).

## 7. Keeping the agent and the app in sync

The agent's output format and the parser (`server/parseAnalysis.js`,
`server-python/parse_analysis.py`) form one contract. If either changes, change
`AGENT_SYSTEM_INSTRUCTIONS.md` **and** both parser files together, then update
[DATA_CONTRACTS.md](DATA_CONTRACTS.md). The parser is tolerant in one
direction (unknown status ⇒ `manual-review`, missing optional fields omitted)
but not the other (a heading without a `FAMILY-NNN` ID never reaches a deck
column).
