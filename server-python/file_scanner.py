# Python port of server/fileScanner.js — same behavior: scans INPUT_DIR /
# OUTPUT_DIR and pairs files by numeric prefix only (e.g. "004_Acme.pdf"
# pairs with "004_anything_analysis.md" regardless of the rest of the name).
#
# WHY PREFIX-ONLY: the Copilot agent reuses the leading digits of the PDF's
# name exactly, but may tidy the rest of the name, and Copilot's upload
# mechanism may append a random suffix to the attachment. The digits are the
# only part guaranteed to survive, so they are the pairing key.
#
# STATELESS: nothing is cached — every call re-reads both folders, so results
# always reflect disk (and the OneDrive sync) as of now. Pairing is
# bidirectional, not a gate: a prefix is a submission as soon as EITHER file
# exists; callers use the `input` / `output` booleans to show "Analysis
# pending" (PDF only) or "Source PDF unavailable" (analysis only).
# Contract details: docs/DATA_CONTRACTS.md section 1.
import re
from config import INPUT_DIR, OUTPUT_DIR

# Input PDF name `{digits}_{anything}.pdf` — group 1 = prefix, group 2 = stem.
INPUT_RE = re.compile(r'^(\d+)_(.+)\.pdf$', re.IGNORECASE)
# Analysis name `{digits}_{anything}_analysis.md` — group 1 = prefix, 2 = stem.
OUTPUT_RE = re.compile(r'^(\d+)_(.+)_analysis\.md$', re.IGNORECASE)


def _list_dir(path):
    """File names (not paths) in `path`; a missing folder counts as empty.

    A folder may not exist yet (e.g. before OneDrive has synced). Unlike the
    Node version, sub-directories are skipped (`is_file()`); other I/O errors
    propagate.
    """
    try:
        return [p.name for p in path.iterdir() if p.is_file()]
    except FileNotFoundError:
        return []


def scan_submissions():
    """Return every submission, latest-first (highest prefix first).

    Each item: { prefix, filename, input, output, input_file, output_file }.
    `input` / `output` are booleans (False = that half of the pair is
    missing); `input_file` / `output_file` are the actual file names or None.

    - `prefix` stays a string ("004"); it is converted with int() only to sort.
    - `filename` is the input PDF's stem if there is one, else the analysis stem.
    - Names that don't match INPUT_RE / OUTPUT_RE are ignored silently.
    - If two files in one folder share a prefix, the one seen last in directory
      order wins (the other is invisible).
    """
    by_prefix = {}

    for name in _list_dir(INPUT_DIR):
        m = INPUT_RE.match(name)
        if not m:
            continue
        prefix, stem = m.group(1), m.group(2)
        entry = by_prefix.setdefault(prefix, {})
        entry['input_file'] = name
        entry['filename'] = stem

    for name in _list_dir(OUTPUT_DIR):
        m = OUTPUT_RE.match(name)
        if not m:
            continue
        prefix, stem = m.group(1), m.group(2)
        entry = by_prefix.setdefault(prefix, {})
        entry['output_file'] = name
        entry.setdefault('filename', stem)

    submissions = [
        {
            'prefix': prefix,
            'filename': e.get('filename'),
            'input': 'input_file' in e,
            'output': 'output_file' in e,
            'input_file': e.get('input_file'),
            'output_file': e.get('output_file'),
        }
        for prefix, e in by_prefix.items()
    ]
    submissions.sort(key=lambda s: int(s['prefix']), reverse=True)
    return submissions
