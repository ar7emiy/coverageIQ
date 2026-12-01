# CoverageIQ Documentation

CoverageIQ is a two-part system for reviewing D&O / management-liability
policies:

- **A Copilot agent** (system instructions + a library of SME-authored
  "skills") reads a policy PDF, classifies which coverages are actually
  provided, applies the eligible rules, and writes **one markdown analysis
  file** to a OneDrive folder through the OneDrive MCP write procedure.
- **This web app** watches the OneDrive-synced `input/` and `output/`
  folders, pairs each PDF with its analysis by numeric filename prefix, and
  shows the coverage snapshot, findings and highlighted source-PDF evidence.

The two halves share nothing but a folder pair and a naming convention.

```
 Broker ─► Copilot agent ─► OneDrive MCP write ─► OneDrive folders ─► sync ─► CoverageIQ server ─► Browser
           (skills/)         {prefix}_{name}_analysis.md  input/ + output/       (scan·pair·parse)     (this repo's UI)
```

## Read in this order

| Doc | Read it to… |
|---|---|
| [FUNCTIONAL_OVERVIEW.md](FUNCTIONAL_OVERVIEW.md) | Understand what the product does, the UI states, and the rule catalog |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Understand how the agent, OneDrive and the app fit together, and why |
| [AGENT_AND_SKILLS.md](AGENT_AND_SKILLS.md) | Configure the agent or write/modify rules |
| [DATA_CONTRACTS.md](DATA_CONTRACTS.md) | Know exactly what files, markdown and JSON the parts exchange |
| [CODE_REFERENCE.md](CODE_REFERENCE.md) | Find your way around the code, file by file |
| [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) | Know the rough edges and risks before extending or deploying |

Existing top-level docs remain valid starting points: `README.md` (running the
app), `CoverageIQ-UI-README.md` (original UI requirements/design rationale),
and the stakeholder decks `coverageiq-architecture.html` /
`coverageiq-production-plan.html`.

## Glossary

| Term | Meaning |
|---|---|
| **Submission** | One policy/quote, identified by its numeric **prefix** (`004`). May have an input PDF, an analysis, or both |
| **Prefix** | The leading digits of `{prefix}_{name}.pdf`; the only key used to pair input and output |
| **Input / output folders** | `…/coverageIQ_AI/input` (PDFs) and `…/output` (`*_analysis.md`), OneDrive-synced |
| **Skill / rule** | One `SKILL.md` giving the agent a coverage standard to check (e.g. DO-001) |
| **RULE-000** | The mandatory first skill; classifies which coverage modules are present and gates the rest |
| **Module / family** | D&O (`DO-*`), EPLI (`EPLI-*`), Fiduciary (`FI-*`), Crime (`CR-*`) |
| **PASS / OPTIMIZATION / MANUAL_REVIEW** | Rule outcomes: meets standard / gap to negotiate / a human must decide |
| **PRESENT / NOT_PRESENT / MANUAL_REVIEW** | RULE-000 outcomes for a module |
| **Evidence** | A verbatim policy quote ending in `(Page n[, section])`; the unit the UI links to the PDF |
| **Section (UI)** | A de-duplicated evidence passage, possibly cited by several rules |
| **Side A / DIC / IVI / IDL** | Insurance terms: coverage for individuals when the company can't indemnify; Difference-in-Conditions; Insured-vs-Insured exclusion; Independent Director Liability |
| **EPLI** | Employment Practices Liability Insurance |
| **MCP** | Model Context Protocol — how the agent calls tools such as the OneDrive write |
| **FDA** | Forward-Deployed Agent developer — embeds with SMEs to turn expertise into rules |
| **SME** | Subject-matter expert (coverage specialist) |
| **POC** | This proof-of-concept build; see KNOWN_LIMITATIONS.md |
