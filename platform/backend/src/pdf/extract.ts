// ============================================================================
// PDF processing: validation, per-page text extraction, OCR fallback.
//
// Uses poppler-utils (pdfinfo / pdftotext / pdftoppm), installed in the
// container image. Pages are numbered by PHYSICAL position (1-based), which is
// the same numbering pdf.js uses in the viewer, so a citation "(Page 7)" is
// always the 7th page of the file regardless of the policy's printed page
// numbers.
//
// Scanned pages (no usable text layer) are rendered to PNG and transcribed by
// the configured vision-capable model (see agent/llm.ts). OCR'd pages get
// citations and evidence verification, but the viewer cannot draw a
// pinpoint highlight on them (there is no text layer to highlight) — it still
// jumps to the page.
// ============================================================================
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export class PdfError extends Error {
  constructor(message: string, readonly userFacing = true) {
    super(message);
    this.name = 'PdfError';
  }
}

export interface PdfInfo {
  pages: number;
  encrypted: boolean;
  title?: string;
  producer?: string;
}

export interface ExtractedDocument {
  pageCount: number;
  /** pages[i] is the text of physical page i+1 (may be '' for blank pages). */
  pages: string[];
  /** Physical page numbers whose text came from OCR. */
  ocrPages: number[];
  /** Scanned pages that were NOT OCR'd (OCR disabled or page cap reached). */
  unreadablePages: number[];
  warnings: string[];
}

export interface ExtractOptions {
  ocrEnabled: boolean;
  ocrMaxPages: number;
  ocrDpi: number;
  scannedPageMinChars: number;
  toolTimeoutMs: number;
  maxPages: number;
  /** Transcribes one rendered page image. Omit to disable OCR. */
  ocr?: (png: Buffer, page: number) => Promise<string>;
  onProgress?: (message: string) => void;
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 512 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || err.message).toString().trim().split('\n').slice(0, 3).join(' ');
        reject(Object.assign(new Error(`${cmd} failed: ${detail}`), { code: (err as NodeJS.ErrnoException).code }));
      } else resolve(stdout);
    });
  });
}

/** Cheap pre-check on the upload itself, before anything is written to disk. */
export function looksLikePdf(head: Buffer): boolean {
  // The PDF spec allows up to 1024 bytes of junk before the header.
  return head.subarray(0, 1024).includes('%PDF-');
}

export async function pdfInfo(file: string, timeoutMs: number): Promise<PdfInfo> {
  let out: string;
  try {
    out = await run('pdfinfo', [file], timeoutMs);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') throw new PdfError('pdfinfo is not installed (poppler-utils)', false);
    throw new PdfError('The file is not a readable PDF (it may be damaged, truncated or password-protected).');
  }
  const field = (name: string) => out.match(new RegExp(`^${name}:\\s*(.*)$`, 'm'))?.[1]?.trim();
  const pages = Number(field('Pages'));
  if (!Number.isInteger(pages) || pages < 1) throw new PdfError('The PDF has no pages.');
  return { pages, encrypted: (field('Encrypted') ?? 'no').startsWith('yes'), title: field('Title'), producer: field('Producer') };
}

/** Text of every page, split on the form feeds pdftotext emits between pages. */
export async function pdfPageTexts(file: string, pageCount: number, timeoutMs: number): Promise<string[]> {
  // Reading order (no -layout): keeps sentences contiguous, which is what the
  // model quotes and what evidence verification searches.
  const out = await run('pdftotext', ['-enc', 'UTF-8', '-eol', 'unix', file, '-'], timeoutMs);
  const pages = out.split('\f').map(cleanPageText);
  // pdftotext ends with a trailing \f -> one extra empty element.
  pages.length = pageCount;
  return Array.from(pages, p => p ?? '');
}

export function cleanPageText(text: string): string {
  return text
    .replace(/­/g, '')            // soft hyphens
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function renderPagePng(file: string, page: number, dpi: number, timeoutMs: number): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ciq-page-'));
  try {
    const root = path.join(dir, 'page');
    await run('pdftoppm', ['-f', String(page), '-l', String(page), '-r', String(dpi), '-png', '-singlefile', file, root], timeoutMs);
    return await readFile(`${root}.png`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Count of letters/digits — a page with fewer than the threshold is "scanned". */
export function meaningfulChars(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
}

export async function extractDocument(file: string, opts: ExtractOptions): Promise<ExtractedDocument> {
  const info = await pdfInfo(file, opts.toolTimeoutMs);
  if (info.pages > opts.maxPages) {
    throw new PdfError(`The PDF has ${info.pages} pages; the limit is ${opts.maxPages} (MAX_PAGES).`);
  }
  opts.onProgress?.(`Reading ${info.pages} pages`);
  let pages: string[];
  try {
    pages = await pdfPageTexts(file, info.pages, opts.toolTimeoutMs);
  } catch {
    throw new PdfError('Text could not be extracted from the PDF (it may be password-protected or damaged).');
  }

  const scanned = pages.flatMap((t, i) => (meaningfulChars(t) < opts.scannedPageMinChars ? [i + 1] : []));
  const ocrPages: number[] = [];
  const unreadablePages: number[] = [];
  const warnings: string[] = [];

  if (scanned.length) {
    const canOcr = opts.ocrEnabled && !!opts.ocr;
    const toOcr = canOcr ? scanned.slice(0, opts.ocrMaxPages) : [];
    unreadablePages.push(...scanned.filter(p => !toOcr.includes(p)));
    for (const [i, page] of toOcr.entries()) {
      opts.onProgress?.(`OCR page ${page} (${i + 1}/${toOcr.length})`);
      const png = await renderPagePng(file, page, opts.ocrDpi, opts.toolTimeoutMs);
      const text = cleanPageText(await opts.ocr!(png, page));
      // A genuinely blank page OCRs to nothing; don't mark it as OCR'd text.
      if (meaningfulChars(text) > 0) {
        pages[page - 1] = text;
        ocrPages.push(page);
      }
    }
    if (!canOcr) {
      const why = opts.ocrEnabled ? 'OCR is unavailable (no vision-capable AI model configured)' : 'OCR is disabled (OCR_ENABLED=false)';
      warnings.push(`${scanned.length} page(s) have no text layer and ${why}: ${scanned.join(', ')}`);
    }
    else if (unreadablePages.length) warnings.push(`OCR page cap (${opts.ocrMaxPages}) reached; not read: ${unreadablePages.join(', ')}`);
  }

  if (pages.every(p => meaningfulChars(p) === 0)) {
    throw new PdfError('No readable text was found in the PDF (scanned document with OCR unavailable?).');
  }
  return { pageCount: info.pages, pages, ocrPages, unreadablePages, warnings };
}

/**
 * The document as the model sees it: every page wrapped in explicit markers
 * carrying the physical page number the model must cite.
 */
export function documentForPrompt(doc: ExtractedDocument): string {
  return doc.pages
    .map((text, i) => {
      const n = i + 1;
      const note = doc.ocrPages.includes(n) ? ' (transcribed by OCR)' : doc.unreadablePages.includes(n) ? ' (scanned image — not readable)' : '';
      return `<<<PAGE ${n}${note}>>>\n${text || '[blank page]'}\n<<<END PAGE ${n}>>>`;
    })
    .join('\n\n');
}
