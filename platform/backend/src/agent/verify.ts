// ============================================================================
// Evidence verification — the guard against invented quotes.
//
// Every verbatim quote the model returns is searched for in the extracted
// page text (normalized: case, punctuation, quotes/dashes, hyphenation and
// whitespace are ignored; "..." splits a quote into fragments that are
// checked independently). Outcomes:
//   * found on the cited page               -> verified
//   * found on a different page             -> page corrected, counted
//   * not found anywhere                    -> label prefixed "Unverified"
// Observations (agent-authored statements such as "No Crime line item
// appears among the coverage parts") are not quotes and are not searched.
//
// The pipeline downgrades a PASS/OPTIMIZATION finding to MANUAL_REVIEW when
// it rests ONLY on unverified quotes (see pipeline.ts).
// ============================================================================

export interface DraftEvidence {
  kind: 'verbatim' | 'observation';
  label: string | null;
  quote: string;
  page: number | null;
  location: string | null;
  note: string | null;
}

export type VerificationOutcome = 'verified' | 'page-corrected' | 'unverified' | 'not-applicable';

export interface VerifiedEvidence extends DraftEvidence {
  outcome: VerificationOutcome;
}

/** Lowercase alphanumeric tokens; everything else is a separator. */
export function tokens(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, '$1$2') // re-join line-break hyphenation
    .replace(/[’‘`´]/g, "'")
    .replace(/'s\b/g, 's')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Fragments of a quote: split on ellipses / bracketed omissions. */
export function fragments(quote: string): string[][] {
  return quote
    .split(/\.{3,}|…|\[\s*\.\.\.\s*\]|\[omitted\]/i)
    .map(tokens)
    .filter(t => t.length >= 3);
}

export class PageIndex {
  private readonly joined: string[];

  constructor(pages: string[]) {
    this.joined = pages.map(p => ` ${tokens(p).join(' ')} `);
  }

  get pageCount(): number {
    return this.joined.length;
  }

  /** True when the fragment (or, for long ones, its head and tail windows) occurs on the page. */
  private onPage(fragment: string[], page: number): boolean {
    const hay = this.joined[page - 1];
    if (!hay) return false;
    if (hay.includes(` ${fragment.join(' ')} `)) return true;
    // Long quotes: tolerate small extraction differences in the middle
    // (column breaks, footnote markers) by requiring the first and last
    // 8 tokens to be present in order.
    if (fragment.length >= 20) {
      const head = ` ${fragment.slice(0, 8).join(' ')} `;
      const tail = ` ${fragment.slice(-8).join(' ')} `;
      const h = hay.indexOf(head);
      return h >= 0 && hay.indexOf(tail, h) >= 0;
    }
    return false;
  }

  /** True when the fragment starts on `page` and runs over onto the next page. */
  private acrossBreak(fragment: string[], page: number): boolean {
    const a = this.joined[page - 1];
    const b = this.joined[page];
    if (!a || !b) return false;
    const i = `${a}${b.trimStart()}`.indexOf(` ${fragment.join(' ')} `);
    return i >= 0 && i < a.length - 1;
  }

  /**
   * Does the quote sit at `page`? The first fragment must start on that page
   * (or straddle its end); later fragments ("...") may continue on the next.
   */
  private matchesAt(frags: string[][], page: number): boolean {
    const [first, ...rest] = frags;
    if (!this.onPage(first, page) && !this.acrossBreak(first, page)) return false;
    return rest.every(f => this.onPage(f, page) || this.acrossBreak(f, page) || this.onPage(f, page + 1));
  }

  /** Physical page where the quote occurs, preferring the cited page; null if nowhere. */
  locate(quote: string, citedPage: number | null): number | null {
    const frags = fragments(quote);
    if (!frags.length) return null;
    if (citedPage && citedPage >= 1 && citedPage <= this.pageCount && this.matchesAt(frags, citedPage)) return citedPage;
    for (let p = 1; p <= this.pageCount; p++) {
      if (this.matchesAt(frags, p)) return p;
    }
    return null;
  }
}

export function verifyEvidence(index: PageIndex, evidence: DraftEvidence[]): VerifiedEvidence[] {
  return evidence.map(e => {
    if (e.kind === 'observation') return { ...e, outcome: 'not-applicable' as const };
    const found = index.locate(e.quote, e.page);
    if (found === null) return { ...e, outcome: 'unverified' as const };
    if (found === e.page) return { ...e, outcome: 'verified' as const };
    return { ...e, page: found, outcome: 'page-corrected' as const };
  });
}
