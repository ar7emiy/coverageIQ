// ============================================================================
// Fuzzy evidence highlighting — ported from the POC frontend
// (normalizeForMatch / wordOverlapScore / findBestWordMatch / wordsToLineRects).
// Quotes drift from the PDF text layer (smart quotes, hyphenation, collapsed
// whitespace), so matching is word-overlap based with a 0.55 threshold.
// ============================================================================

export interface PositionedWord {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/[^a-z0-9'\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function wordOverlapScore(queryWords: string[], windowWords: string[]): number {
  const pool = new Map<string, number>();
  for (const w of windowWords) pool.set(w, (pool.get(w) ?? 0) + 1);
  let hits = 0;
  for (const w of queryWords) {
    const n = pool.get(w) ?? 0;
    if (n > 0) {
      hits++;
      pool.set(w, n - 1);
    }
  }
  return hits / Math.max(queryWords.length, windowWords.length);
}

/** Best-matching run of page words for the quote, or null below the threshold. */
export function findBestWordMatch<W extends { text: string }>(pageWords: W[], queryText: string, threshold = 0.55): W[] | null {
  const queryWords = normalizeForMatch(queryText).split(' ').filter(Boolean);
  if (!queryWords.length || !pageWords.length) return null;
  const pageNorm = pageWords.map(w => normalizeForMatch(w.text));
  const qLen = queryWords.length;
  const minWin = Math.max(1, Math.floor(qLen * 0.7));
  const maxWin = Math.min(pageNorm.length, Math.ceil(qLen * 1.3));
  let best: { score: number; start: number; end: number } | null = null;
  for (let start = 0; start < pageNorm.length; start++) {
    for (let len = minWin; len <= maxWin && start + len <= pageNorm.length; len++) {
      const score = wordOverlapScore(queryWords, pageNorm.slice(start, start + len));
      if (!best || score > best.score) best = { score, start, end: start + len };
    }
  }
  if (!best || best.score < threshold) return null;
  return pageWords.slice(best.start, best.end);
}

/** One rectangle per text line covered by the matched words. */
export function wordsToLineRects(words: PositionedWord[]): { x0: number; x1: number; y0: number; y1: number }[] {
  const lines = new Map<number, { x0: number; x1: number; y0: number; y1: number }>();
  for (const w of words) {
    const key = Math.round(w.y0 / 3);
    const l = lines.get(key);
    if (!l) lines.set(key, { x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1 });
    else {
      l.x0 = Math.min(l.x0, w.x0);
      l.x1 = Math.max(l.x1, w.x1);
      l.y0 = Math.min(l.y0, w.y0);
      l.y1 = Math.max(l.y1, w.y1);
    }
  }
  return [...lines.values()];
}
