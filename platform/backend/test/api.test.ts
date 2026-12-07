// API end to end, in-process: upload -> inline queue -> mock agent -> analysis
// file -> detail/pdf/markdown routes. Uses Fastify inject (no ports).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { loadSkills } from '../src/agent/skills.js';
import { MockProvider } from '../src/agent/mock.js';
import { buildApp } from '../src/api/app.js';
import { AnalysisProcessor } from '../src/jobs/processor.js';
import { InlineQueue } from '../src/jobs/queue.js';
import { Store, sanitizeName } from '../src/storage/store.js';
import { repoRoot, samplePdf, skillsDir, stubPdf } from './helpers.js';

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'ciq-api-'));
after(() => rm(dataDir, { recursive: true, force: true }));

async function makeApp(env: Record<string, string> = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, { DATA_DIR: dataDir, SKILLS_DIR: skillsDir, WEB_DIR: path.join(dataDir, 'no-web'), LLM_PROVIDER: 'mock' }, env);
  const cfg = loadConfig();
  process.env = saved;
  const store = new Store(cfg.dataDir);
  await store.init();
  const skills = await loadSkills(cfg.skillsDir);
  const provider = new MockProvider();
  return { store, cfg, skills, provider };
}

async function setup(env: Record<string, string> = {}) {
  const base = await makeApp(env);
  let queue!: InlineQueue;
  const lazy = { kind: 'inline' as const, enqueue: (p: string) => queue.enqueue(p), startWorker: async () => {}, close: async () => {} };
  const app = await buildApp({ cfg: base.cfg, store: base.store, queue: lazy, provider: base.provider, skills: base.skills, version: 'test', logger: false });
  queue = new InlineQueue(base.store, app.log);
  await queue.startWorker(new AnalysisProcessor(base.store, base.provider, base.skills, base.cfg, app.log), 2);
  return { app, queue, store: base.store };
}

function multipart(filename: string, data: Buffer, contentType = 'application/pdf') {
  const boundary = '----ciqtest' + Math.random().toString(16).slice(2);
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, data, tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const { app, queue } = await setup();
after(() => app.close());

test('health and info', async () => {
  assert.equal((await app.inject('/healthz')).statusCode, 200);
  const ready = await app.inject('/readyz');
  assert.equal(ready.json().ok, true);
  const info = (await app.inject('/api/info')).json();
  assert.equal(info.demoMode, true);
  assert.equal(info.rules.length, 13);
});

test('upload -> analysis -> POC-compatible detail, pdf and markdown', async () => {
  const pdf = await readFile(samplePdf);
  const res = await app.inject({ method: 'POST', url: '/api/submissions', ...multipart('008_DO Policy Wordings.pdf', pdf) });
  assert.equal(res.statusCode, 202, res.body);
  const { prefix, job } = res.json();
  assert.equal(prefix, '001');
  assert.equal(job.status, 'queued');

  await queue.drained();
  const list = (await app.inject('/api/submissions')).json();
  assert.equal(list[0].prefix, '001');
  assert.equal(list[0].filename, 'DO_Policy_Wordings');
  assert.equal(list[0].output, true);
  assert.equal(list[0].job.status, 'complete');
  assert.equal(list[0].job.pageCount, 18);
  assert.ok(list[0].outputUpdatedAt);
  // Demo-mode quotes are taken from the text, so all of them verify.
  assert.equal(list[0].job.verification.unverified, 0);

  const detail = (await app.inject('/api/submissions/001')).json();
  assert.equal(detail.coverage.length, 4);
  assert.equal(detail.coverage[0].module, 'Private Company D&O');
  assert.ok(detail.flags.length >= 8);
  assert.ok(detail.flags.every((f: { id: string; status: string }) => /^DO-|^EPLI-/.test(f.id) && f.status === 'manual-review'));

  const pdfRes = await app.inject('/api/submissions/001/pdf');
  assert.equal(pdfRes.statusCode, 200);
  assert.equal(pdfRes.headers['content-type'], 'application/pdf');
  assert.equal(pdfRes.rawPayload.length, pdf.length);

  const md = await app.inject('/api/submissions/001/analysis.md');
  assert.equal(md.statusCode, 200);
  assert.match(md.body, /^## RULE-000 — Coverage Classification\n/);
  assert.match(md.headers['content-disposition'] as string, /001_DO_Policy_Wordings_analysis\.md/);
  const onDisk = await readFile(path.join(dataDir, 'output/001_DO_Policy_Wordings_analysis.md'), 'utf8');
  assert.equal(md.body, onDisk);
});

test('the legacy POC parser reads the platform-written analysis identically', async () => {
  const { createRequire } = await import('node:module');
  const legacy = createRequire(import.meta.url)(path.join(repoRoot, 'server/parseAnalysis.js'));
  const text = await readFile(path.join(dataDir, 'output/001_DO_Policy_Wordings_analysis.md'), 'utf8');
  const detail = (await app.inject('/api/submissions/001')).json();
  assert.deepEqual(JSON.parse(JSON.stringify(legacy.parseAnalysisMarkdown(text))), { coverage: detail.coverage, flags: detail.flags });
});

test('damaged PDF fails cleanly; reanalyze works and conflicts while running', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/submissions', ...multipart('stub.pdf', await readFile(stubPdf)) });
  assert.equal(res.statusCode, 202);
  const { prefix } = res.json();
  await queue.drained();
  const failed = (await app.inject('/api/submissions')).json().find((s: { prefix: string }) => s.prefix === prefix);
  assert.equal(failed.job.status, 'failed');
  assert.match(failed.job.error, /not a readable PDF/);
  assert.equal((await app.inject(`/api/submissions/${prefix}`)).json().flags.length, 0);

  const re = await app.inject({ method: 'POST', url: '/api/submissions/001/reanalyze' });
  assert.equal(re.statusCode, 202);
  const again = await app.inject({ method: 'POST', url: '/api/submissions/001/reanalyze' });
  assert.equal(again.statusCode, 409);
  await queue.drained();
  const done = (await app.inject('/api/submissions')).json().find((s: { prefix: string }) => s.prefix === '001');
  assert.equal(done.job.status, 'complete');
});

test('rejects non-PDFs, bad prefixes and unknown submissions', async () => {
  const html = await app.inject({ method: 'POST', url: '/api/submissions', ...multipart('x.pdf', Buffer.from('<html></html>')) });
  assert.equal(html.statusCode, 415);
  const ext = await app.inject({ method: 'POST', url: '/api/submissions', ...multipart('x.txt', Buffer.from('%PDF-1.4')) });
  assert.equal(ext.statusCode, 415);
  assert.equal((await app.inject({ method: 'POST', url: '/api/submissions' })).statusCode, 400);
  assert.equal((await app.inject('/api/submissions/abc')).statusCode, 400);
  assert.equal((await app.inject('/api/submissions/999')).statusCode, 404);
  assert.equal((await app.inject('/api/submissions/999/pdf')).statusCode, 404);
  assert.equal((await app.inject('/api/nope')).statusCode, 404);
});

test('existing POC analysis files dropped into the data folder are listed and parsed', async () => {
  await writeFile(path.join(dataDir, 'output/050_Imported_analysis.md'), await readFile(path.join(repoRoot, 'test_coverageIQ_data/output/008_DO_Policy_Wordings_analysis.md')));
  const list = (await app.inject('/api/submissions')).json();
  assert.equal(list[0].prefix, '050');
  assert.equal(list[0].input, false);
  const detail = (await app.inject('/api/submissions/050')).json();
  assert.equal(detail.coverage.length, 4);
});

test('upload size limit and basic auth', async () => {
  const { app: small } = await setup({ MAX_UPLOAD_MB: '1', BASIC_AUTH_USER: 'u', BASIC_AUTH_PASSWORD: 'p w' });
  after(() => small.close());
  assert.equal((await small.inject('/api/info')).statusCode, 401);
  assert.equal((await small.inject('/healthz')).statusCode, 200);
  const auth = { authorization: 'Basic ' + Buffer.from('u:p w').toString('base64') };
  assert.equal((await small.inject({ url: '/api/info', headers: auth })).statusCode, 200);
  const wrong = { authorization: 'Basic ' + Buffer.from('u:nope').toString('base64') };
  assert.equal((await small.inject({ url: '/api/info', headers: wrong })).statusCode, 401);
  const big = multipart('big.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1.5 * 1024 * 1024)]));
  const res = await small.inject({ method: 'POST', url: '/api/submissions', payload: big.payload, headers: { ...big.headers, ...auth } });
  assert.equal(res.statusCode, 413);
});

test('serves the SPA with index.html fallback when a web build exists', async () => {
  const web = path.join(dataDir, 'web');
  await mkdir(web, { recursive: true });
  await writeFile(path.join(web, 'index.html'), '<!doctype html><title>t</title>');
  await writeFile(path.join(web, 'main-ABC.js'), 'console.log(1)');
  const { app: withWeb } = await setup({ WEB_DIR: web });
  after(() => withWeb.close());
  const root = await withWeb.inject('/');
  assert.equal(root.statusCode, 200);
  assert.equal(root.headers['cache-control'], 'no-cache');
  assert.equal((await withWeb.inject('/main-ABC.js')).headers['cache-control'], 'public, max-age=31536000, immutable');
  const deep = await withWeb.inject('/submissions/001');
  assert.equal(deep.statusCode, 200);
  assert.match(deep.body, /<title>t<\/title>/);
  assert.equal((await withWeb.inject('/api/missing')).statusCode, 404);
});

test('filename sanitizing', () => {
  assert.equal(sanitizeName('../../etc/passwd.pdf'), 'passwd');
  assert.equal(sanitizeName('012_Acme Corp (2025) D&O.PDF'), 'Acme_Corp_2025_D_O');
  assert.equal(sanitizeName('.pdf'), 'policy');
});
