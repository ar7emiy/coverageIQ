// ============================================================================
// Skills loader — the SAME skill files the Copilot Studio agent used.
//
//   skills/AGENT_SYSTEM_INSTRUCTIONS.md   -> analysis guidance (system prompt)
//   skills/rules/<id>/SKILL.md            -> one rule each (Agent Skills format:
//                                            YAML front matter + markdown body)
//
// Adding a rule is still "drop a new SKILL.md folder in skills/rules": the
// platform discovers it on start-up, derives its family from the ID prefix
// (DO-*, EPLI-*, FI-*, CR-*) and gates it on RULE-000 exactly like the
// Copilot agent did. No code change is needed for new rules.
// ============================================================================
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { MODULE_ORDER, type ModuleCode } from '@coverageiq/shared';

export interface RuleSkill {
  id: string;          // "DO-002"
  name: string;        // "Insured vs. Insured / Bankruptcy Carve-Back"
  family: string;      // "DO"
  folder: string;      // "do-002-ivi-bankruptcy-carveback"
  description: string; // front-matter description
  body: string;        // full markdown (front matter removed)
}

export interface SkillSet {
  /** Guidance sections from AGENT_SYSTEM_INSTRUCTIONS.md that apply to the platform. */
  guidance: string;
  classification: RuleSkill;
  rules: RuleSkill[];
}

/**
 * Sections of AGENT_SYSTEM_INSTRUCTIONS.md that are about Copilot plumbing
 * (destination folder, OneDrive save, chat summary, filename prefix) rather
 * than about analysing a policy. The platform handles those itself.
 */
const COPILOT_ONLY_SECTIONS = [/^your job$/i];

function frontMatter(text: string): { meta: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

/** Value under a `## Heading` written as `` `value` `` on the next non-empty line. */
function headingValue(body: string, heading: string): string | undefined {
  const re = new RegExp(`^##\\s+${heading}\\s*\\n+\\s*\`?([^\`\\n]+)\`?`, 'mi');
  return body.match(re)?.[1]?.trim();
}

/** Split markdown into `## ` sections, ignoring headings inside ``` fences. */
export function splitSections(markdown: string): { heading: string; text: string }[] {
  const sections: { heading: string; text: string }[] = [];
  let current: { heading: string; lines: string[] } = { heading: '', lines: [] };
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const h = !inFence && line.match(/^##\s+(.*)$/);
    if (h) {
      sections.push({ heading: current.heading, text: current.lines.join('\n') });
      current = { heading: h[1].trim(), lines: [line] };
    } else current.lines.push(line);
  }
  sections.push({ heading: current.heading, text: current.lines.join('\n') });
  return sections.filter(s => s.text.trim());
}

export async function parseSkillFile(file: string): Promise<RuleSkill> {
  const raw = await readFile(file, 'utf8');
  const { meta, body } = frontMatter(raw);
  const h1 = body.match(/^#\s+([A-Za-z]{2,6}-\d+)\s+[—-]\s+(.+)$/m);
  const id = (headingValue(body, 'Rule ID') ?? h1?.[1])?.toUpperCase();
  const name = headingValue(body, 'Rule Name') ?? h1?.[2]?.trim();
  if (!id || !/^[A-Z]{2,6}-\d+$/.test(id) || !name) {
    throw new Error(`${file}: could not determine the rule ID and name (expected "## Rule ID" / "## Rule Name" sections or a "# ID — Name" title)`);
  }
  return {
    id,
    name,
    family: id.split('-')[0],
    folder: path.basename(path.dirname(file)),
    description: meta.description ?? '',
    body: body.trim(),
  };
}

export async function loadSkills(skillsDir: string): Promise<SkillSet> {
  const instructions = await readFile(path.join(skillsDir, 'AGENT_SYSTEM_INSTRUCTIONS.md'), 'utf8');
  const guidance = splitSections(instructions)
    .filter(s => s.heading && !COPILOT_ONLY_SECTIONS.some(re => re.test(s.heading)))
    .map(s => s.text.trim())
    .join('\n\n');

  const rulesDir = path.join(skillsDir, 'rules');
  const folders = (await readdir(rulesDir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort();
  const all: RuleSkill[] = [];
  for (const folder of folders) {
    const file = path.join(rulesDir, folder, 'SKILL.md');
    try {
      all.push(await parseSkillFile(file));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // folder without a SKILL.md
      throw err;
    }
  }
  const classification = all.find(r => r.id === 'RULE-000');
  if (!classification) throw new Error(`${rulesDir}: RULE-000 (coverage classification) skill not found`);

  const known = new Set<string>(MODULE_ORDER.map(m => m.code));
  const rules = all.filter(r => r.id !== 'RULE-000');
  const seen = new Set<string>();
  for (const r of rules) {
    if (seen.has(r.id)) throw new Error(`Duplicate rule ID ${r.id} in ${rulesDir}`);
    seen.add(r.id);
    if (!known.has(r.family)) {
      throw new Error(`${r.folder}: rule family "${r.family}" is not one of ${[...known].join(', ')} — RULE-000 cannot gate it`);
    }
  }
  rules.sort((a, b) => familyRank(a.family) - familyRank(b.family) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  return { guidance, classification, rules };
}

function familyRank(family: string): number {
  const i = MODULE_ORDER.findIndex(m => m.code === family);
  return i < 0 ? 99 : i;
}

export function rulesForModules(skills: SkillSet, present: Set<ModuleCode>): RuleSkill[] {
  return skills.rules.filter(r => present.has(r.family as ModuleCode));
}
