// ============================================================================
// Right-hand PDF pane — port of the POC's buildPdfPane / renderRealPdfPane.
//
// States (same as the POC): no submission | source PDF unavailable | PDF
// without analysis (browser-native viewer) | no evidence | rendering |
// rendered with highlights | render failed (sticky, with Retry).
//
// pdf.js renders every page to a canvas once per analysis version; evidence
// quotes are located on their cited page by fuzzy word matching
// (@coverageiq/shared highlight.ts, identical to the POC) and drawn as
// clickable boxes. Zoom is CSS-only; the pane is drag-resizable.
// ============================================================================
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { findBestWordMatch, wordsToLineRects, type EvidenceSection, type PositionedWord } from '@coverageiq/shared';
import { ApiService } from './api.service';
import { Store } from './store';

type PdfJs = typeof import('pdfjs-dist');
let pdfjsPromise: Promise<PdfJs> | null = null;

/** pdf.js is lazy-loaded (it's large) and its worker is served from /pdfjs/. */
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist').then(lib => {
    lib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
    return lib;
  });
  return pdfjsPromise;
}

/** Canvas rasterized at 2x the "100%" size so CSS zoom stays crisp. */
const RENDER_DENSITY = 2;
const RENDER_TIMEOUT_MS = 60_000;

type PaneState = 'none' | 'no-input' | 'native' | 'no-evidence' | 'loading' | 'rendered' | 'error';

@Component({
  selector: 'ciq-pdf-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'pdf-sidebar',
    '[class.open]': 'store.pdfOpen()',
    '[class.resizing]': 'resizing()',
    '[style.flex-basis]': 'store.pdfOpen() && width() ? width() + "px" : null',
    '[style.width]': 'store.pdfOpen() && width() ? width() + "px" : null',
  },
  template: `
    <div class="pdf-resize-handle" [class.active]="resizing()" title="Drag to resize" (mousedown)="startResize($event)"></div>
    <div class="pdf-bar-header">
      <span class="pdf-header-title">{{ store.current()?.filename ?? '—' }}</span>
      @if (state() === 'rendered') {
        <div class="pdf-zoom-controls">
          <button class="btn-pdf-zoom" title="Zoom out" (click)="adjustZoom(-0.2)">−</button>
          <span class="pdf-zoom-label">{{ zoomLabel() }}</span>
          <button class="btn-pdf-zoom" title="Zoom in" (click)="adjustZoom(0.2)">+</button>
        </div>
      }
      <button class="btn-pdf-close" title="Close PDF viewer" (click)="store.pdfOpen.set(false)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12" /></svg>
      </button>
    </div>
    <div class="pdf-document-scroll" #scroll>
      @switch (state()) {
        @case ('none') {
          <div class="empty-state-view">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>
            <div class="es-title">No submission selected</div>
            <p>Select a submission to preview its evidence.</p>
          </div>
        }
        @case ('no-input') {
          <div class="empty-state-view">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a1 1 0 00.86 1.5h18.64a1 1 0 00.86-1.5L13.71 3.86a1 1 0 00-1.72 0z" /></svg>
            <div class="es-title">Source PDF unavailable</div>
            <p>The original PDF for this submission wasn't found — only the analysis is available.</p>
          </div>
        }
        @case ('native') {
          <iframe class="pdf-native-frame" [src]="nativeUrl()" [title]="store.current()?.filename ?? 'PDF'"></iframe>
        }
        @case ('no-evidence') {
          <div class="empty-state-view">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9" /><path d="M12 8v4M12 16h.01" /></svg>
            <div class="es-title">No evidence yet</div>
            <p>Evidence quotes will appear here, grouped by page, once analysis is available.</p>
          </div>
        }
        @case ('loading') {
          <div class="empty-state-view">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9" /><path d="M12 8v4M12 16h.01" /></svg>
            <div class="es-title">Loading PDF…</div>
          </div>
        }
        @case ('error') {
          <div class="empty-state-view">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a1 1 0 00.86 1.5h18.64a1 1 0 00.86-1.5L13.71 3.86a1 1 0 00-1.72 0z" /></svg>
            <div class="es-title">PDF couldn't be rendered</div>
            <p>{{ errorText() }}</p>
            <button class="btn-doc-link" type="button" style="margin-top: 10px" (click)="retry()">Retry →</button>
          </div>
        }
      }
      <!-- Rendered pages are appended here imperatively (canvas + highlight boxes). -->
      <div class="pdf-pages" #pages [style.display]="state() === 'rendered' ? 'contents' : 'none'"></div>
    </div>
  `,
})
export class PdfPaneComponent {
  protected readonly store = inject(Store);
  private readonly api = inject(ApiService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly pagesEl = viewChild.required<ElementRef<HTMLDivElement>>('pages');
  private readonly scrollEl = viewChild.required<ElementRef<HTMLDivElement>>('scroll');

  protected readonly zoom = signal(1);
  protected readonly zoomLabel = computed(() => `${Math.round(this.zoom() * 100)}%`);
  protected readonly width = signal<number | null>(null);
  protected readonly resizing = signal(false);
  protected readonly errorText = signal('');

  /** Key of what is rendered / failed / in flight: "<prefix>@<analysis version>". */
  private readonly renderedKey = signal<string | null>(null);
  private readonly erroredKey = signal<string | null>(null);
  private readonly loadingKey = signal<string | null>(null);
  private renderToken = 0;
  private pendingScroll: { sectionId: string; page: number | null } | null = null;

  private readonly docKey = computed(() => {
    const cur = this.store.current();
    return cur ? `${cur.prefix}@${cur.outputUpdatedAt ?? ''}` : null;
  });

  protected readonly nativeUrl = computed(() => {
    const cur = this.store.current();
    return cur ? this.sanitizer.bypassSecurityTrustResourceUrl(this.api.pdfUrl(cur.prefix)) : null;
  });

  protected readonly state = computed<PaneState>(() => {
    const cur = this.store.current();
    if (!cur) return 'none';
    if (!cur.input) return 'no-input';
    if (!cur.output || !this.store.detail()) return 'native';
    if (!this.store.sectionModel().sections.length) return 'no-evidence';
    const key = this.docKey();
    if (this.renderedKey() === key) return 'rendered';
    if (this.erroredKey() === key) return 'error';
    return 'loading';
  });

  constructor() {
    // Start a render when a new document/analysis version needs one.
    effect(() => {
      if (this.state() !== 'loading') return;
      const key = this.docKey()!;
      if (untracked(this.loadingKey) === key) return; // already in flight
      const cur = untracked(this.store.current)!;
      const sections = untracked(this.store.sectionModel).sections;
      void this.render(key, cur.prefix, sections);
    });

    // Dim / emphasize highlights when the selection changes.
    effect(() => {
      const active = this.store.activeSectionIds();
      if (this.state() !== 'rendered') return;
      this.applyHighlightState(active);
    });

    // Scroll requests from rule cards / "Jump to Page".
    effect(() => {
      const req = this.store.scrollRequest();
      if (!req) return;
      this.pendingScroll = { sectionId: req.sectionId, page: req.page };
      if (untracked(this.state) === 'rendered') this.flushScroll();
    });

    effect(() => {
      const z = this.zoom();
      this.pagesEl().nativeElement.querySelectorAll<HTMLDivElement>('.pdf-real-page').forEach(wrap => this.applyZoomToPage(wrap.parentElement as HTMLDivElement, wrap, z));
    });

    const move = (e: MouseEvent) => {
      if (!this.resizing()) return;
      this.width.set(Math.max(320, Math.min(window.innerWidth - 400, window.innerWidth - e.clientX)));
    };
    const up = () => this.resizing.set(false);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      this.renderToken++;
    });
  }

  protected startResize(e: MouseEvent): void {
    this.resizing.set(true);
    e.preventDefault();
  }

  protected adjustZoom(delta: number): void {
    this.zoom.update(z => Math.max(0.5, Math.min(4, Math.round((z + delta) * 20) / 20)));
  }

  protected retry(): void {
    this.erroredKey.set(null);
  }

  private applyZoomToPage(outer: HTMLDivElement, wrap: HTMLDivElement, z: number): void {
    const baseW = parseFloat(wrap.dataset['baseWidth'] ?? '0');
    const baseH = parseFloat(wrap.dataset['baseHeight'] ?? '0');
    outer.style.width = `${baseW * z}px`;
    outer.style.height = `${baseH * z}px`;
    wrap.style.transform = `scale(${z})`;
  }

  private applyHighlightState(active: Set<string> | null): void {
    this.pagesEl().nativeElement.querySelectorAll<HTMLElement>('[data-section-id]').forEach(el => {
      const id = el.dataset['sectionId']!;
      el.classList.toggle('active-highlight', !!active && active.has(id));
      el.classList.toggle('dimmed', !!active && !active.has(id));
    });
  }

  private flushScroll(): void {
    const req = this.pendingScroll;
    if (!req) return;
    this.pendingScroll = null;
    requestAnimationFrame(() => {
      const root = this.pagesEl().nativeElement;
      // Pinpoint box when the quote was located; otherwise the cited page.
      const el = root.querySelector<HTMLElement>(`[data-section-anchor="${req.sectionId}"]`) ?? (req.page ? root.querySelector<HTMLElement>(`[data-page="${req.page}"]`) : null);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  private async render(key: string, prefix: string, sections: EvidenceSection[]): Promise<void> {
    const token = ++this.renderToken;
    this.loadingKey.set(key);
    const container = this.pagesEl().nativeElement;
    container.replaceChildren();
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), RENDER_TIMEOUT_MS));
    try {
      await Promise.race([this.renderPages(container, prefix, sections, token), timeout]);
      if (token !== this.renderToken) return;
      this.renderedKey.set(key);
      this.applyHighlightState(this.store.activeSectionIds());
      this.flushScroll();
    } catch (err) {
      if (token !== this.renderToken) return;
      console.error('PDF rendering failed:', err);
      this.errorText.set(
        err instanceof Error && err.message === 'timeout'
          ? "The PDF viewer didn't finish loading in time."
          : 'Something went wrong while rendering this PDF.',
      );
      this.erroredKey.set(key);
    } finally {
      if (token === this.renderToken) this.loadingKey.set(null);
    }
  }

  private async renderPages(container: HTMLDivElement, prefix: string, sections: EvidenceSection[], token: number): Promise<void> {
    const pdfjs = await loadPdfJs();
    const pdf = await pdfjs.getDocument({ url: this.api.pdfUrl(prefix), withCredentials: true }).promise;
    if (token !== this.renderToken) return;

    const byPage = new Map<number, EvidenceSection[]>();
    for (const s of sections) if (s.matchPage) byPage.set(s.matchPage, [...(byPage.get(s.matchPage) ?? []), s]);
    let unmatched = 0;

    // "100%" = fit to pane width; the pane is visible (open) or has a default width.
    const paneWidth = Math.max(280, (this.scrollEl().nativeElement.clientWidth || 420) - 48);
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      if (token !== this.renderToken) return;
      const page = await pdf.getPage(pageNum);
      const unscaled = page.getViewport({ scale: 1 });
      const baseScale = Math.max(0.4, Math.min(2, paneWidth / unscaled.width));
      const baseViewport = page.getViewport({ scale: baseScale });
      const renderViewport = page.getViewport({ scale: baseScale * RENDER_DENSITY });

      const outer = document.createElement('div');
      outer.className = 'pdf-page-zoom-wrap';
      outer.dataset['page'] = String(pageNum);
      const wrap = document.createElement('div');
      wrap.className = 'pdf-real-page';
      wrap.dataset['baseWidth'] = String(baseViewport.width);
      wrap.dataset['baseHeight'] = String(baseViewport.height);
      wrap.style.width = `${baseViewport.width}px`;
      wrap.style.height = `${baseViewport.height}px`;
      const canvas = document.createElement('canvas');
      canvas.width = renderViewport.width;
      canvas.height = renderViewport.height;
      wrap.appendChild(canvas);
      outer.appendChild(wrap);
      container.appendChild(outer);
      this.applyZoomToPage(outer, wrap, this.zoom());

      await page.render({ canvas, viewport: renderViewport }).promise;

      const pageSections = byPage.get(pageNum);
      if (!pageSections?.length) continue;
      const words = this.pageWords(pdfjs, await page.getTextContent(), baseViewport);
      for (const s of pageSections) {
        const matched = findBestWordMatch(words, s.text);
        if (!matched) {
          unmatched++;
          continue; // still reachable via its rule card and page jump
        }
        wordsToLineRects(matched).forEach((r, i) => {
          const box = document.createElement('div');
          box.className = 'pdf-real-highlight';
          box.dataset['sectionId'] = s.id;
          if (i === 0) box.dataset['sectionAnchor'] = s.id;
          box.style.left = `${r.x0}px`;
          box.style.top = `${r.y0}px`;
          box.style.width = `${Math.max(4, r.x1 - r.x0)}px`;
          box.style.height = `${Math.max(4, r.y1 - r.y0)}px`;
          box.title = s.rules.map(x => x.label).join(' · ');
          box.addEventListener('click', () => this.store.selectSection(s.id));
          wrap.appendChild(box);
        });
      }
    }
    if (unmatched) console.warn(`${unmatched} evidence quote(s) couldn't be located precisely in the PDF text layer (scanned page or transcription drift) — still reachable via their rule cards.`);
  }

  /** pdf.js gives per-item boxes; approximate per-word boxes by character share. */
  private pageWords(pdfjs: PdfJs, textContent: { items: unknown[] }, viewport: { transform: number[] }): PositionedWord[] {
    const words: PositionedWord[] = [];
    for (const raw of textContent.items) {
      const item = raw as { str?: string; transform?: number[]; width?: number };
      if (!item.str || !item.str.trim() || !item.transform) continue;
      const tx = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
      const height = Math.hypot(tx[2], tx[3]) || 10;
      const width = (item.width ?? 0) * Math.hypot(viewport.transform[0], viewport.transform[1]);
      const totalChars = item.str.length || 1;
      let cursor = tx[4];
      for (const token of item.str.split(/(\s+)/)) {
        const tokenWidth = width * (token.length / totalChars);
        if (token.trim()) words.push({ text: token, x0: cursor, x1: cursor + tokenWidth, y0: tx[5] - height, y1: tx[5] });
        cursor += tokenWidth;
      }
    }
    return words;
  }
}
