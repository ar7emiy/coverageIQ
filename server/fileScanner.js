// ============================================================================
// fileScanner.js — discovers submissions by looking at the two folders.
//
// Scans INPUT_DIR / OUTPUT_DIR and pairs files by their numeric prefix only
// (e.g. "004_Acme.pdf" pairs with "004_anything_analysis.md" regardless of
// the rest of the filename) — matches the README's "running numeric prefix"
// framing and stays robust if the skill normalizes/renames the stem.
//
// WHY PREFIX-ONLY: the Copilot agent is told to reuse the leading digits of
// the PDF's name exactly, but it may tidy the rest of the name, and Copilot's
// upload mechanism may append a random suffix to the attachment. The digits
// are the only part that is guaranteed to survive, so they are the pairing key.
//
// STATELESS: nothing is cached; every call re-reads both directories, so the
// result always reflects disk (and OneDrive sync) as of "now". The server
// calls this on every API request.
//
// PAIRING IS BIDIRECTIONAL, NOT A GATE: a prefix is a submission as soon as
// EITHER file exists. Callers use the `input` / `output` booleans to decide
// whether to show "Analysis pending" (PDF only) or "Source PDF unavailable"
// (analysis only). See docs/DATA_CONTRACTS.md §1.
// ============================================================================
const fs = require('fs');
const path = require('path');
const { INPUT_DIR, OUTPUT_DIR } = require('./config');

/** Input PDF name: `{digits}_{anything}.pdf` — group 1 = prefix, 2 = stem. */
const INPUT_RE = /^(\d+)_(.+)\.pdf$/i;
/** Analysis name: `{digits}_{anything}_analysis.md` — group 1 = prefix, 2 = stem. */
const OUTPUT_RE = /^(\d+)_(.+)_analysis\.md$/i;

/**
 * Directory listing that treats a missing folder as empty (the folders may not
 * exist yet, e.g. before OneDrive has synced). Any other I/O error propagates.
 * @param {string} dir
 * @returns {string[]} file names (not paths)
 */
function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/**
 * Returns submissions sorted latest-first (highest prefix first), each:
 * { prefix, filename, input, output, inputFile, outputFile }
 * `input`/`output` are booleans — false means that half of the pair is
 * missing, which is what the dropdown's "Missing input/output file"
 * warning is driven by.
 *
 * Details:
 *  - `prefix` is kept as a STRING ("004"); it is only converted with Number()
 *    for sorting, so "004" and "4" are distinct submissions.
 *  - `filename` is the input PDF's stem when there is one, otherwise the
 *    analysis file's stem.
 *  - Files whose names don't match INPUT_RE / OUTPUT_RE are ignored silently.
 *  - If two files in the same folder share a prefix, the one encountered last
 *    in directory-listing order wins (the other is invisible).
 *
 * @returns {{prefix:string, filename:string, input:boolean, output:boolean,
 *            inputFile:(string|null), outputFile:(string|null)}[]}
 */
function scanSubmissions() {
  const byPrefix = new Map();

  for (const name of listDir(INPUT_DIR)) {
    const m = name.match(INPUT_RE);
    if (!m) continue;
    const [, prefix, stem] = m;
    const entry = byPrefix.get(prefix) || {};
    entry.inputFile = name;
    entry.filename = stem;
    byPrefix.set(prefix, entry);
  }

  for (const name of listDir(OUTPUT_DIR)) {
    const m = name.match(OUTPUT_RE);
    if (!m) continue;
    const [, prefix, stem] = m;
    const entry = byPrefix.get(prefix) || {};
    entry.outputFile = name;
    if (!entry.filename) entry.filename = stem;
    byPrefix.set(prefix, entry);
  }

  return [...byPrefix.entries()]
    .map(([prefix, e]) => ({
      prefix,
      filename: e.filename,
      input: Boolean(e.inputFile),
      output: Boolean(e.outputFile),
      inputFile: e.inputFile || null,
      outputFile: e.outputFile || null,
    }))
    .sort((a, b) => Number(b.prefix) - Number(a.prefix));
}

module.exports = { scanSubmissions };
