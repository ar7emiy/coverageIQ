// ============================================================================
// App shell — splash screen, navbar (submission switcher, upload, deck reset,
// PDF toggle), workspace, PDF pane and the cube loader. Mirrors the POC's
// #splashScreen / #appShell markup and behavior, plus upload (button and
// drag-and-drop) and a demo-mode banner.
// ============================================================================
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, HostListener, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import type { SubmissionSummary } from '@coverageiq/shared';
import { ApiService, errorMessage } from './api.service';
import { createCubeEngine, type CubeEngine } from './cube-engine';
import { PdfPaneComponent } from './pdf-pane.component';
import { Store, isJobActive } from './store';
import { WorkspaceComponent } from './workspace.component';

const JOB_TAG: Record<string, string> = {
  queued: 'Queued',
  extracting: 'Analyzing — reading PDF',
  classifying: 'Analyzing — classifying',
  evaluating: 'Analyzing — evaluating rules',
  failed: 'Analysis failed',
};

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WorkspaceComponent, PdfPaneComponent],
  templateUrl: './app.html',
})
export class App {
  protected readonly store = inject(Store);
  private readonly api = inject(ApiService);

  private readonly splashCanvas = viewChild.required<ElementRef<HTMLCanvasElement>>('splashCanvas');
  private readonly loaderCanvas = viewChild.required<ElementRef<HTMLCanvasElement>>('loaderCanvas');
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');

  private splashEngine?: CubeEngine;
  private loaderEngine?: CubeEngine;

  protected readonly splashHidden = signal(false);
  protected readonly entering = signal(false);
  protected readonly ready = signal(false);
  protected readonly menuOpen = signal(false);
  protected readonly loaderShow = signal(false);
  protected readonly loaderName = signal('—');
  protected readonly dragging = signal(false);
  protected readonly uploadState = signal<{ name: string; fraction: number; error?: string } | null>(null);
  private dragDepth = 0;

  protected readonly demoMode = computed(() => this.store.info()?.demoMode ?? false);
  protected readonly maxUploadMb = computed(() => this.store.info()?.maxUploadMb ?? 50);

  constructor() {
    afterNextRender(() => {
      this.splashEngine = createCubeEngine(this.splashCanvas().nativeElement);
      this.splashEngine.setStaticAssembled();
      this.loaderEngine = createCubeEngine(this.loaderCanvas().nativeElement);
    });
    inject(DestroyRef).onDestroy(() => {
      this.splashEngine?.dispose();
      this.loaderEngine?.dispose();
    });
  }

  /** "Enter CoverageIQ": shrink + boot animation while the first data loads. */
  protected async enter(): Promise<void> {
    if (this.entering()) return;
    this.entering.set(true);
    const init = this.store.init().catch(err => console.error(err));
    await this.splashEngine?.shrinkAway(0.3);
    await this.splashEngine?.playForward();
    await init;
    this.splashHidden.set(true);
    this.ready.set(true);
    this.splashEngine?.dispose();
  }

  protected tagFor(s: SubmissionSummary): { cls: string; text: string } | null {
    if (s.job && (isJobActive(s.job) || (s.job.status === 'failed' && !s.output))) {
      return { cls: s.job.status === 'failed' ? 'missing-source' : 'pending', text: JOB_TAG[s.job.status] };
    }
    if (!s.output) return { cls: 'pending', text: 'Analysis pending' };
    if (!s.input) return { cls: 'missing-source', text: 'Source PDF unavailable' };
    return null;
  }

  protected toggleMenu(): void {
    if (this.store.submissions().length) this.menuOpen.update(v => !v);
  }

  @HostListener('document:click', ['$event'])
  protected onDocumentClick(e: MouseEvent): void {
    if (!(e.target as HTMLElement).closest('.doc-dropdown')) this.menuOpen.set(false);
  }

  /** Switch submission with the cube loader (POC selectFile). */
  protected async selectFile(prefix: string): Promise<void> {
    this.menuOpen.set(false);
    if (prefix === this.store.selectedPrefix() || this.store.switching) return;
    const target = this.store.viewable().find(s => s.prefix === prefix);
    if (!target) return;
    this.store.switching = true;
    this.loaderName.set(target.filename);
    this.loaderShow.set(true);
    try {
      await this.loaderEngine?.playReverseCompressed(this.store.ensureDetail(target));
      this.store.select(prefix);
    } finally {
      this.loaderShow.set(false);
      this.store.switching = false;
    }
  }

  protected togglePdf(): void {
    this.store.pdfOpen.update(v => !v);
  }

  // ---------- upload ----------
  protected chooseFile(): void {
    this.fileInput().nativeElement.click();
  }

  protected onFileChosen(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) this.uploadFile(file);
  }

  private uploadFile(file: File): void {
    if (!/\.pdf$/i.test(file.name)) {
      this.uploadState.set({ name: file.name, fraction: 0, error: 'Only PDF files can be analyzed.' });
      return;
    }
    if (file.size > this.maxUploadMb() * 1024 * 1024) {
      this.uploadState.set({ name: file.name, fraction: 0, error: `The file is larger than ${this.maxUploadMb()} MB.` });
      return;
    }
    this.uploadState.set({ name: file.name, fraction: 0 });
    this.api.upload(file).subscribe({
      next: ev => {
        if (ev.kind === 'progress') this.uploadState.set({ name: file.name, fraction: ev.fraction });
        else {
          this.uploadState.set(null);
          this.store.upsert(ev.submission);
          this.store.select(ev.submission.prefix);
        }
      },
      error: err => this.uploadState.set({ name: file.name, fraction: 0, error: errorMessage(err) }),
    });
  }

  @HostListener('window:dragenter', ['$event'])
  protected onDragEnter(e: DragEvent): void {
    if (!this.ready() || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    this.dragDepth++;
    this.dragging.set(true);
  }

  @HostListener('window:dragover', ['$event'])
  protected onDragOver(e: DragEvent): void {
    if (this.dragging()) e.preventDefault();
  }

  @HostListener('window:dragleave')
  protected onDragLeave(): void {
    if (--this.dragDepth <= 0) {
      this.dragDepth = 0;
      this.dragging.set(false);
    }
  }

  @HostListener('window:drop', ['$event'])
  protected onDrop(e: DragEvent): void {
    if (!this.dragging()) return;
    e.preventDefault();
    this.dragDepth = 0;
    this.dragging.set(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) this.uploadFile(file);
  }
}
