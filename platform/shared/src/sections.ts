// ============================================================================
// View model helpers shared by the UI — ported from the POC frontend
// (public/index.html: collectSections, flagsForModule, countByStatus) so the
// Angular app behaves identically and the logic is unit-testable.
// ============================================================================
import { extractPageInfo } from './citations.js';
import { MODULE_ORDER, type Flag, type FlagStatus, type ParsedAnalysis } from './contracts.js';

/** One real PDF passage, possibly cited by several rules. */
export interface EvidenceSection {
  id: string;
  /** Page spec for display ("11", "8-10", "unknown"). */
  page: string;
  /** First page number to search/scroll to; null when unknown. */
  matchPage: number | null;
  detail?: string;
  /** Quote text without citation and outer quotation marks. */
  text: string;
  /** Rules citing it. key = "flag<index>", or null for RULE-000 coverage evidence. */
  rules: { key: string | null; label: string }[];
}

export interface SectionModel {
  sections: EvidenceSection[];
  /** "flag3-0" / "cov0-1" (source quote) -> section id */
  sectionIdBySourceKey: Record<string, string>;
}

export function normalizeQuoteText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Every evidence quote (coverage + rules) becomes a section; quotes with the
 * same page and normalized text are merged so a shared passage is
 * highlighted once and lists every rule that cites it.
 */
export function collectSections(detail: ParsedAnalysis): SectionModel {
  const raw: { sourceKey: string; page: string; matchPage: number | null; detail?: string; text: string; ruleKey: string | null; ruleLabel: string }[] = [];
  detail.coverage.forEach((c, i) => {
    (c.evidence ?? []).forEach((e, idx) => {
      const info = extractPageInfo(e.quote);
      raw.push({
        sourceKey: `cov${i}-${idx}`, page: info.pages ?? 'unknown', matchPage: info.page, detail: info.detail, text: info.text,
        ruleKey: null, ruleLabel: `Coverage — ${c.module}${e.label ? ` (${e.label})` : ''}`,
      });
    });
  });
  detail.flags.forEach((f, j) => {
    (f.evidence ?? []).forEach((e, idx) => {
      const info = extractPageInfo(e.quote);
      raw.push({
        sourceKey: `flag${j}-${idx}`, page: info.pages ?? 'unknown', matchPage: info.page, detail: info.detail, text: info.text,
        ruleKey: `flag${j}`, ruleLabel: `${f.id ? `${f.id} — ` : ''}${f.name}${e.label ? ` (${e.label})` : ''}`,
      });
    });
  });

  const sections: EvidenceSection[] = [];
  const byKey = new Map<string, number>();
  const sectionIdBySourceKey: Record<string, string> = {};
  for (const r of raw) {
    const dedupKey = `${r.page}||${normalizeQuoteText(r.text)}`;
    let gi = byKey.get(dedupKey);
    if (gi === undefined) {
      gi = sections.length;
      sections.push({ id: `sec-${gi}`, page: r.page, matchPage: r.matchPage, detail: r.detail, text: r.text, rules: [] });
      byKey.set(dedupKey, gi);
    }
    const section = sections[gi];
    if (!section.rules.some(x => x.key === r.ruleKey)) section.rules.push({ key: r.ruleKey, label: r.ruleLabel });
    sectionIdBySourceKey[r.sourceKey] = section.id;
  }
  return { sections, sectionIdBySourceKey };
}

/** Issues first: Optimization, then Manual Review, then Pass. */
const STATUS_SORT_ORDER: Record<FlagStatus, number> = { optimization: 0, 'manual-review': 1, pass: 2 };

/** A module's rules (by ID prefix), attention-first; each keeps its index in `flags`. */
export function flagsForModule(flags: Flag[], code: string): { flag: Flag; index: number }[] {
  return flags
    .map((flag, index) => ({ flag, index }))
    .filter(({ flag }) => !!flag.id && flag.id.toUpperCase().startsWith(`${code}-`))
    .sort((a, b) => (STATUS_SORT_ORDER[a.flag.status] ?? 99) - (STATUS_SORT_ORDER[b.flag.status] ?? 99) || a.index - b.index);
}

export function countByStatus(flags: Flag[]): Record<FlagStatus, number> {
  const c: Record<FlagStatus, number> = { pass: 0, optimization: 0, 'manual-review': 0 };
  for (const f of flags) if (c[f.status] !== undefined) c[f.status]++;
  return c;
}

/** Module code for a coverage position (the contract's fixed DO, EPLI, FI, CR order). */
export const moduleCodeAt = (i: number) => MODULE_ORDER[i]?.code;
