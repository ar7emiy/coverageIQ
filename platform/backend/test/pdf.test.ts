// PDF processing against the real sample documents (needs poppler-utils).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractDocument, documentForPrompt, looksLikePdf, renderPagePng, PdfError } from '../src/pdf/extract.js';
import { samplePdf, stubPdf } from './helpers.js';

const opts = { ocrEnabled: true, ocrMaxPages: 5, ocrDpi: 72, scannedPageMinChars: 40, toolTimeoutMs: 60_000, maxPages: 400 };

test('extracts per-page text from a real policy wording', async () => {
  const doc = await extractDocument(samplePdf, opts);
  assert.equal(doc.pageCount, 18);
  assert.equal(doc.pages.length, 18);
  assert.match(doc.pages[0], /DIRECTORS AND OFFICERS LIABILITY/i);
  assert.match(doc.pages[4], /liquidator, receiver or administrative receiver/);
  assert.deepEqual(doc.ocrPages, []);
  const prompt = documentForPrompt(doc);
  assert.match(prompt, /^<<<PAGE 1>>>\n/);
  assert.match(prompt, /<<<END PAGE 18>>>$/);
});

test('scanned pages go to OCR; blank OCR results are not marked as OCR text', async () => {
  // Treat every page as "scanned" by setting an impossible threshold.
  const seen: number[] = [];
  const doc = await extractDocument(samplePdf, {
    ...opts,
    scannedPageMinChars: 1e9,
    ocrMaxPages: 2,
    ocr: async (png, page) => {
      assert.ok(png.subarray(1, 4).toString() === 'PNG');
      seen.push(page);
      return page === 1 ? 'OCR TEXT for page one' : '';
    },
  });
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(doc.ocrPages, [1]);
  assert.equal(doc.pages[0], 'OCR TEXT for page one');
  assert.deepEqual(doc.unreadablePages, Array.from({ length: 16 }, (_, i) => i + 3));
  assert.match(doc.warnings.join(), /OCR page cap/);
});

test('rejects damaged PDFs and enforces the page limit', async () => {
  await assert.rejects(extractDocument(stubPdf, opts), (e: unknown) => e instanceof PdfError && /not a readable PDF/.test(e.message));
  await assert.rejects(extractDocument(samplePdf, { ...opts, maxPages: 10 }), /18 pages; the limit is 10/);
});

test('PDF signature check', async () => {
  assert.ok(looksLikePdf(Buffer.from('%PDF-1.7\n...')));
  assert.ok(!looksLikePdf(Buffer.from('<html>')));
  const png = await renderPagePng(samplePdf, 1, 50, 60_000);
  assert.ok(png.length > 1000);
});
