// ============================================================================
// Evidence citation helpers — "…quote…" (Page 12, Section 4.1)
//
// Same rules as extractPageInfo() in the POC frontend (public/index.html):
// the LAST "(Page …)" group in the string is the citation; for a range or
// list only the first page number is used as the highlight target; "Page
// unknown" yields page = null.
// ============================================================================

export interface CitationInfo {
  /** The quote with the trailing citation removed and outer quotes stripped. */
  text: string;
  /** First cited page number, or null when unknown/missing. */
  page: number | null;
  /** The page spec as written, e.g. "11", "8-10" or "unknown". */
  pages?: string;
  /** Everything after "Page n" inside the parentheses, e.g. "Section 4.1". */
  detail?: string;
  /** The raw citation text without parentheses, e.g. "Page 12, Section 4.1". */
  citation?: string;
}

// Groups: 1 citation body, 2 page spec, 3 detail, 4 trailing commentary.
// Unlike the POC, a citation followed by " — commentary" is still recognized
// (the sample outputs do this for structural/absence evidence).
const CITATION_RE = /\((Pages?\s+([^),]*)(?:,\s*([^)]*))?)\)(\s*(?:[—–-].*)?)$/i;

export function extractPageInfo(quote: string): CitationInfo {
  const m = quote.match(CITATION_RE);
  if (!m || m.index === undefined) {
    return { text: stripQuotes(quote), page: null };
  }
  const pageNum = (m[2] || '').match(/\d+/);
  const before = quote.slice(0, m.index).trim();
  return {
    text: stripQuotes(before),
    page: pageNum ? Number(pageNum[0]) : null,
    pages: m[2].trim() || undefined,
    detail: m[3]?.trim() || undefined,
    citation: m[1].trim(),
  };
}

function stripQuotes(s: string): string {
  return s.trim().replace(/^["“”']+|["“”']+$/g, '').trim();
}

/** Rebuild the citation with a corrected page, keeping detail and commentary. */
export function withPage(quote: string, page: number): string {
  const m = quote.match(CITATION_RE);
  if (!m || m.index === undefined) return `${quote.trim()} (Page ${page})`;
  const detail = m[3]?.trim();
  return `${quote.slice(0, m.index).trim()} (Page ${page}${detail ? `, ${detail}` : ''})${m[4] ?? ''}`;
}
