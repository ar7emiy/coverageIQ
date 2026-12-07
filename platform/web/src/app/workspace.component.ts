// ============================================================================
// Center workspace — port of the POC's renderWorkspace(): coverage cards
// (RULE-000 snapshot), status filter + search, the 4-column rule deck with
// linked selection — plus the platform's job states (queued / analyzing /
// failed), analysis summary bar and upload empty state.
//
// All text is bound with Angular interpolation, i.e. HTML-escaped (POC
// limitation: unescaped innerHTML).
// ============================================================================
import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { MODULE_ORDER, countByStatus, extractPageInfo, flagsForModule, type CoverageEntry, type Flag, type FlagStatus } from '@coverageiq/shared';
import { ApiService, errorMessage } from './api.service';
import { Store, isJobActive, type StatusFilter } from './store';

const FLAG_CLASS: Record<FlagStatus, string> = { optimization: 'opt', 'manual-review': 'rev', pass: 'pass' };
const FLAG_LABEL: Record<FlagStatus, string> = { optimization: 'Optimization', 'manual-review': 'Manual Review', pass: 'Pass' };
const TAG_CLASS: Record<string, string> = { present: 'present', 'not-present': 'not-present', 'manual-review': 'review' };
const TAG_LABEL: Record<string, string> = { present: 'Present', 'not-present': 'Not Present', 'manual-review': 'Manual Review' };
const FALLBACK_TITLES = ['Private Company D&O', 'Employment Practices Liability', 'Fiduciary Liability', 'Commercial Crime'];
const JOB_STEPS = [
  { status: 'queued', label: 'Queued' },
  { status: 'extracting', label: 'Reading PDF' },
  { status: 'classifying', label: 'Coverage classification' },
  { status: 'evaluating', label: 'Evaluating rules' },
  { status: 'complete', label: 'Done' },
];

interface RuleView {
  flag: Flag;
  key: string;
  cls: string;
  label: string;
  evidence: { label?: string; text: string; page: string | null; sectionId?: string }[];
  search: string;
}

@Component({
  selector: 'ciq-workspace',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, DecimalPipe],
  host: { class: 'workspace-scroll' },
  templateUrl: './workspace.component.html',
})
export class WorkspaceComponent {
  protected readonly store = inject(Store);
  protected readonly api = inject(ApiService);
  readonly upload = output<void>();

  protected readonly modules = MODULE_ORDER;
  protected readonly flagLabel = FLAG_LABEL;
  protected readonly tagClass = TAG_CLASS;
  protected readonly tagLabel = TAG_LABEL;
  protected readonly openDetails = signal<Set<string>>(new Set());
  protected readonly actionError = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly current = this.store.current;
  protected readonly job = computed(() => this.current()?.job);
  protected readonly jobActive = computed(() => isJobActive(this.job()));
  protected readonly steps = computed(() => {
    const status = this.job()?.status ?? 'queued';
    const at = JOB_STEPS.findIndex(s => s.status === status);
    return JOB_STEPS.slice(0, -1).map((s, i) => ({ ...s, state: i < at ? 'done' : i === at ? 'active' : 'todo' }));
  });
  protected readonly progressPct = computed(() => {
    const j = this.job();
    if (!j) return 0;
    const base = { queued: 2, extracting: 10, classifying: 25, evaluating: 35, complete: 100, failed: 100 }[j.status];
    if (j.status === 'evaluating' && j.progress?.total) return 35 + Math.round((60 * j.progress.done) / j.progress.total);
    return base;
  });

  protected readonly coverage = computed(() => this.store.detail()?.coverage ?? []);
  protected readonly flags = computed(() => this.store.detail()?.flags ?? []);
  protected readonly counts = computed(() => countByStatus(this.flags()));

  protected readonly moduleViews = computed(() => {
    const coverage = this.coverage();
    const flags = this.flags();
    const { sectionIdBySourceKey } = this.store.sectionModel();
    const expanded = this.store.expanded();
    return MODULE_ORDER.map((m, i) => {
      const c: CoverageEntry = coverage[i] ?? { module: FALLBACK_TITLES[i], status: 'manual-review' };
      const title = coverage[i]?.module || FALLBACK_TITLES[i];
      const rules = flagsForModule(flags, m.code).map(({ flag, index }) => this.ruleView(flag, index, sectionIdBySourceKey));
      const counts = countByStatus(rules.map(r => r.flag));
      const firstEv = c.evidence?.[0];
      const ev = firstEv ? extractPageInfo(firstEv.quote) : null;
      return {
        code: m.code,
        title,
        coverage: c,
        rules,
        counts,
        expanded: expanded.has(m.code),
        metrics: c.status === 'present'
          ? `${c.limit || 'Not Stated'}${c.retention ? ` · ${c.retention} retention` : ''}`
          : c.status === 'not-present' ? 'Not Purchased' : c.limit || 'Requires manual review',
        evidence: ev ? { text: ev.text, page: ev.pages ? `Page ${ev.pages}${ev.detail ? `, ${ev.detail}` : ''}` : 'Page unknown' } : null,
      };
    });
  });

  private ruleView(flag: Flag, index: number, sectionIdBySourceKey: Record<string, string>): RuleView {
    const key = `flag${index}`;
    const evidence = (flag.evidence ?? []).map((e, idx) => {
      const info = extractPageInfo(e.quote);
      return { label: e.label, text: info.text, page: info.pages ?? null, sectionId: info.page ? sectionIdBySourceKey[`${key}-${idx}`] : undefined };
    });
    const search = [flag.id, flag.name, FLAG_LABEL[flag.status], flag.finding, flag.recommendation, flag.reasoning, flag.confidence, ...evidence.flatMap(e => [e.label, e.text])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return { flag, key, cls: FLAG_CLASS[flag.status] ?? 'rev', label: FLAG_LABEL[flag.status] ?? flag.status, evidence, search };
  }

  protected visible(rule: RuleView): boolean {
    const filter = this.store.activeFilter();
    const q = this.store.searchQuery().trim().toLowerCase();
    const sectionFilter = this.store.sectionRuleFilter();
    return (filter === 'all' || rule.flag.status === filter) && (!q || rule.search.includes(q)) && (!sectionFilter || sectionFilter.has(rule.key));
  }

  protected setFilter(f: StatusFilter): void {
    this.store.activeFilter.set(f);
  }

  protected onSearch(e: Event): void {
    this.store.searchQuery.set((e.target as HTMLInputElement).value);
  }

  protected toggleDetails(code: string, e: Event): void {
    const open = (e.target as HTMLDetailsElement).open;
    this.openDetails.update(s => {
      const next = new Set(s);
      if (open) next.add(code);
      else next.delete(code);
      return next;
    });
  }

  protected jump(sectionId: string, e: Event): void {
    e.stopPropagation();
    this.store.selectSection(sectionId);
  }

  protected async reanalyze(): Promise<void> {
    const cur = this.current();
    if (!cur) return;
    this.busy.set(true);
    this.actionError.set(null);
    try {
      this.store.upsert(await this.api.reanalyze(cur.prefix));
    } catch (err) {
      this.actionError.set(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }

  protected sectionBanner = computed(() => {
    const f = this.store.sectionRuleFilter();
    if (!f) return null;
    return f.size ? `Showing rule${f.size > 1 ? 's' : ''} for the selected PDF passage` : 'Selected PDF passage supports coverage classification only — no rule cites it directly';
  });
}
