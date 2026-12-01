# Python port of server/server.js — no third-party dependencies, standard
# library only (http.server), so `python server.py` is the only setup step.
# Same routes, same behavior:
#   GET /api/submissions          -> list of { prefix, filename, input, output }
#   GET /api/submissions/<prefix> -> { prefix, filename, coverage, flags }
#   GET /api/submissions/<prefix>/pdf -> raw application/pdf of the input file
#   GET /*                        -> static files from ../public
#
# ROLE: the only process in the viewer. It is stateless and read-only: it
# looks at INPUT_DIR / OUTPUT_DIR (OneDrive-synced folders the Copilot agent
# writes into), pairs files via file_scanner, converts an analysis .md to JSON
# via parse_analysis, and hosts the static frontend in ../public. The browser
# polls these routes (~every 3 s); there is no push channel, database or auth.
# The server listens on 0.0.0.0 (all interfaces).
#
# Differences from the Node version worth knowing: JSON is emitted with
# ensure_ascii (non-ASCII becomes \uXXXX — semantically identical, not
# byte-identical), the static handler parses the URL path before lookup (so
# query strings work) and resolves paths to block traversal outside public/.
# Contracts: docs/DATA_CONTRACTS.md. Architecture: docs/ARCHITECTURE.md.
import json
import mimetypes
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from config import PORT, INPUT_DIR, OUTPUT_DIR
from file_scanner import scan_submissions
from parse_analysis import parse_analysis_markdown

PUBLIC_DIR = (Path(__file__).resolve().parent.parent / 'public').resolve()
PREFIX_RE = re.compile(r'^/api/submissions/(\d+)$')
PDF_RE = re.compile(r'^/api/submissions/(\d+)/pdf$')
MIME = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm'}


class Handler(BaseHTTPRequestHandler):
    """Request handler; GET only (other verbs get the base class's 501)."""

    def _send_json(self, status, data):
        """Write `data` as a JSON response with the given HTTP status."""
        # Compact separators to match Node's default JSON.stringify output.
        body = json.dumps(data, separators=(',', ':')).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _serve_static(self, path):
        """Serve a file from PUBLIC_DIR (`/` -> index.html); 404 on miss or traversal."""
        req_path = '/index.html' if path == '/' else path
        file_path = (PUBLIC_DIR / req_path.lstrip('/')).resolve()

        try:
            file_path.relative_to(PUBLIC_DIR)
        except ValueError:
            self.send_response(404)
            self.end_headers()
            return

        if not file_path.is_file():
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b'Not found')
            return

        content_type = MIME.get(file_path.suffix) or mimetypes.guess_type(str(file_path))[0] or 'application/octet-stream'
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        """Route: /api/submissions, /api/submissions/<prefix>, .../<prefix>/pdf, else static."""
        path = urlparse(self.path).path

        # List every submission (PDF-only, analysis-only, or both) — the
        # dropdown shows all of them, tagged by whichever side is missing.
        if path == '/api/submissions':
            submissions = [
                {'prefix': s['prefix'], 'filename': s['filename'], 'input': s['input'], 'output': s['output']}
                for s in scan_submissions()
            ]
            return self._send_json(200, submissions)

        # Coverage snapshot + flags for one submission, parsed from its
        # analysis .md on demand. No analysis yet (PDF uploaded, not yet
        # reviewed) is not an error — it just returns empty coverage/flags;
        # only a wholly unknown prefix 404s.
        m = PREFIX_RE.match(path)
        if m:
            prefix = m.group(1)
            sub = next((s for s in scan_submissions() if s['prefix'] == prefix), None)
            if not sub:
                return self._send_json(404, {'error': 'Unknown submission'})
            if not sub['output']:
                return self._send_json(200, {'prefix': prefix, 'filename': sub['filename'], 'coverage': [], 'flags': []})
            md_path = OUTPUT_DIR / sub['output_file']
            try:
                text = md_path.read_text(encoding='utf-8')
            except OSError:
                return self._send_json(500, {'error': 'Could not read analysis file'})
            parsed = parse_analysis_markdown(text)
            return self._send_json(200, {'prefix': prefix, 'filename': sub['filename'], **parsed})

        # Raw PDF passthrough — lets the PDF pane show the real source
        # document via the browser's native PDF viewer, independent of the
        # evidence-highlight reconstruction (which needs analysis to exist
        # first). Used in particular when a PDF has been uploaded but no
        # analysis exists yet.
        m = PDF_RE.match(path)
        if m:
            prefix = m.group(1)
            sub = next((s for s in scan_submissions() if s['prefix'] == prefix), None)
            if not sub or not sub['input']:
                self.send_response(404)
                self.end_headers()
                return
            try:
                data = (INPUT_DIR / sub['input_file']).read_bytes()
            except OSError:
                self.send_response(500)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/pdf')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        return self._serve_static(path)

    def log_message(self, format, *args):
        pass  # keep console quiet, matching the Node version


if __name__ == '__main__':
    server = ThreadingHTTPServer(('0.0.0.0', PORT), Handler)
    print(f'CoverageIQ running at http://localhost:{PORT}')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
