// ============================================================================
// Application state (signals) — the Angular equivalent of the POC's module
// globals (submissions, detailCache, selectedPrefix, expandedModules,
// activeFilter, searchQuery, selectedRuleKey, selectedSectionId,
// sectionRuleFilter) and its poll() loop.
//
// Difference from the POC: the detail cache is keyed by the analysis file's
// modification time (outputUpdatedAt), so a re-run analysis is picked up
// without reloading the page (POC limitation: cache never invalidated).
// ============================================================================
import { Injectable, computed, inject, signal } from '@angular/core';
import { collectSections, MODULE_ORDER, type FlagStatus, type JobInfo, type PlatformInfo, type SubmissionDetail, type SubmissionSummary } from '@coverageiq/shared';
import { ApiService } from './api.service';

export const POLL_INTERVAL_MS = 3000;
export type StatusFilter = 'all' | FlagStatus;
const ACTIVE_JOB = new Set<JobInfo['status']>(['queued', 'extracting', 'classifying', 'evaluating']);

export const isJobActive = (job?: JobInfo) => !!job && ACTIVE_JOB.has(job.status);

/** One-shot request for the PDF pane to scroll to a section (or page). */
export interface ScrollRequest {
  sectionId: string;
  page: number | null;
  nonce: number;
}

@Injectable({ providedIn: 'root' })
export class Store {
  private readonly api = inject(ApiService);

  readonly info = signal<PlatformInfo | null>(null);
  readonly submissions = signal<SubmissionSummary[]>([]);
  readonly selectedPrefix = signal<string | null>(null);
  private readonly details = signal<Record<string, { version: string; detail: SubmissionDetail }>>({});

  readonly expandedModules = signal<Set<string> | null>(null);
  readonly activeFilter = signal<StatusFilter>('all');
  readonly searchQuery = signal('');
  readonly selectedRuleKey = signal<string | null>(null);
  readonly selectedSectionId = signal<string | null>(null);
  readonly sectionRuleFilter = signal<Set<string> | null>(null);
  readonly pdfOpen = signal(true);
  readonly scrollRequest = signal<ScrollRequest | null>(null);
  readonly connectionError = signal<string | null>(null);

  readonly viewable = computed(() => this.submissions().filter(s => s.input || s.output));
  readonly current = computed(() => this.viewable().find(s => s.prefix === this.selectedPrefix()) ?? null);
  readonly detail = computed<SubmissionDetail | null>(() => {
    const cur = this.current();
    return cur ? this.details()[cur.prefix]?.detail ?? null : null;
  });
  readonly sectionModel = computed(() => collectSections(this.detail() ?? { coverage: [], flags: [] }));

  /** Section ids to emphasize in the PDF pane (null = no selection, show all normally). */
  readonly activeSectionIds = computed<Set<string> | null>(() => {
    const sec = this.selectedSectionId();
    if (sec) return new Set([sec]);
    const rule = this.selectedRuleKey();
    if (!rule) return null;
    return new Set(this.sectionModel().sections.filter(s => s.rules.some(r => r.key === rule)).map(s => s.id));
  });

  private polling?: ReturnType<typeof setInterval>;
  private scrollNonce = 0;
  /** True while the loader animation runs; polling pauses like the POC's isSwitching. */
  switching = false;

  private versionOf(s: SubmissionSummary): string {
    return s.outputUpdatedAt ?? 'v';
  }

  /** Fetch detail when the analysis exists and the cached copy is missing or stale. */
  async ensureDetail(s: SubmissionSummary): Promise<void> {
    if (!s.output) return;
    const cached = this.details()[s.prefix];
    if (cached && cached.version === this.versionOf(s)) return;
    const detail = await this.api.detail(s.prefix);
    this.details.update(d => ({ ...d, [s.prefix]: { version: this.versionOf(detail) || this.versionOf(s), detail } }));
  }

  async refresh(): Promise<void> {
    try {
      this.submissions.set(await this.api.submissions());
      this.connectionError.set(null);
    } catch {
      this.connectionError.set('Connection to the CoverageIQ server lost — retrying…');
      return;
    }
    const viewable = this.viewable();
    if (!viewable.some(s => s.prefix === this.selectedPrefix())) {
      this.selectedPrefix.set(viewable[0]?.prefix ?? null);
      this.resetView();
    }
    const cur = this.current();
    if (cur) await this.ensureDetail(cur).catch(() => undefined);
  }

  async init(): Promise<void> {
    this.info.set(await this.api.info().catch(() => null));
    await this.refresh();
    this.polling ??= setInterval(() => {
      if (!this.switching) void this.refresh();
    }, POLL_INTERVAL_MS);
  }

  /** Reset per-submission view state (POC: selectFile / poll selection change). */
  resetView(): void {
    this.expandedModules.set(null);
    this.activeFilter.set('all');
    this.searchQuery.set('');
    this.clearSelection();
  }

  clearSelection(): void {
    this.sectionRuleFilter.set(null);
    this.selectedSectionId.set(null);
    this.selectedRuleKey.set(null);
  }

  select(prefix: string): void {
    this.selectedPrefix.set(prefix);
    this.resetView();
  }

  /** Effective expanded modules: default = first PRESENT module (POC behavior). */
  readonly expanded = computed<Set<string>>(() => {
    const explicit = this.expandedModules();
    if (explicit) return explicit;
    const coverage = this.detail()?.coverage ?? [];
    const first = MODULE_ORDER.find((_, i) => coverage[i]?.status === 'present');
    return new Set(first ? [first.code] : []);
  });

  toggleModule(code: string): void {
    const exp = this.expanded();
    const onlyThis = exp.size === 1 && exp.has(code);
    this.expandedModules.set(onlyThis ? new Set() : new Set([code]));
    this.clearSelection();
  }

  resetDeck(): void {
    this.expandedModules.set(new Set());
    this.activeFilter.set('all');
    this.searchQuery.set('');
    this.clearSelection();
  }

  private requestScroll(sectionId: string, page: number | null): void {
    this.scrollRequest.set({ sectionId, page, nonce: ++this.scrollNonce });
  }

  /** Rule card click: highlight every passage it cites, scroll to the first (rule -> PDF). */
  selectRule(ruleKey: string): void {
    this.selectedRuleKey.set(ruleKey);
    this.selectedSectionId.set(null);
    this.sectionRuleFilter.set(null);
    this.pdfOpen.set(true);
    const first = this.sectionModel().sections.find(s => s.rules.some(r => r.key === ruleKey));
    if (first) this.requestScroll(first.id, first.matchPage);
  }

  /** Passage click / "Jump to Page": filter the deck to the rules citing it (PDF -> rule). */
  selectSection(sectionId: string): void {
    const section = this.sectionModel().sections.find(s => s.id === sectionId);
    if (!section) return;
    if (this.selectedSectionId() === sectionId) {
      this.clearSelection();
      return;
    }
    this.selectedSectionId.set(sectionId);
    this.selectedRuleKey.set(null);
    this.pdfOpen.set(true);
    const ruleKeys = section.rules.map(r => r.key).filter((k): k is string => !!k);
    this.sectionRuleFilter.set(new Set(ruleKeys));
    if (ruleKeys.length) {
      // Expand every module that has a cited rule.
      const flags = this.detail()?.flags ?? [];
      const modules = new Set<string>();
      for (const key of ruleKeys) {
        const id = flags[Number(key.replace('flag', ''))]?.id ?? '';
        const code = MODULE_ORDER.find(m => id.toUpperCase().startsWith(`${m.code}-`))?.code;
        if (code) modules.add(code);
      }
      this.expandedModules.set(modules);
    }
    this.requestScroll(sectionId, section.matchPage);
  }

  /** Insert/replace a submission returned by upload/reanalyze without waiting for the poll. */
  upsert(s: SubmissionSummary): void {
    this.submissions.update(list => {
      const rest = list.filter(x => x.prefix !== s.prefix);
      return [s, ...rest].sort((a, b) => Number(b.prefix) - Number(a.prefix));
    });
  }
}
