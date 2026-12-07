// Copies the pdf.js worker (matching the installed pdfjs-dist version) into
// public/pdfjs/ so it is served same-origin at /pdfjs/pdf.worker.min.mjs.
// npm workspaces hoist pdfjs-dist outside this project, where Angular's asset
// config cannot reach it — hence this tiny pre-build step.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const src = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'build', 'pdf.worker.min.mjs');
const dest = path.join(import.meta.dirname, '..', 'public', 'pdfjs');
mkdirSync(dest, { recursive: true });
copyFileSync(src, path.join(dest, 'pdf.worker.min.mjs'));
console.log(`pdf.js worker -> public/pdfjs/ (${path.relative(process.cwd(), src)})`);
