// ============================================================================
// HTTP API + static Angular app (Fastify).
//
//   GET  /healthz                              liveness
//   GET  /readyz                               readiness (data dir writable)
//   GET  /api/info                             provider, demo flag, limits, rules
//   GET  /api/submissions                      list (POC-compatible + job, outputUpdatedAt)
//   GET  /api/submissions/:prefix              { coverage, flags, job, ... } (POC-compatible)
//   GET  /api/submissions/:prefix/pdf          the uploaded PDF (POC-compatible)
//   GET  /api/submissions/:prefix/analysis.md  raw analysis markdown (download)
//   POST /api/submissions                      multipart upload (field "file") -> 202 + job
//   POST /api/submissions/:prefix/reanalyze    re-run the agent on an existing PDF
//   GET  /*                                    Angular SPA (index.html fallback)
//
// The first three /api/submissions routes keep the POC's response shapes, so
// the POC's single-file UI also works against this server.
// ============================================================================
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { parseAnalysisMarkdown, type PlatformInfo, type SubmissionDetail, type SubmissionSummary } from '@coverageiq/shared';
import type { Config } from '../config.js';
import type { LlmProvider } from '../agent/llm.js';
import type { SkillSet } from '../agent/skills.js';
import type { JobQueue } from '../jobs/queue.js';
import { looksLikePdf } from '../pdf/extract.js';
import type { Store, SubmissionFiles } from '../storage/store.js';

export interface AppDeps {
  cfg: Config;
  store: Store;
  queue: JobQueue;
  provider: LlmProvider;
  skills: SkillSet;
  version: string;
  /** Serve only /healthz and /readyz (ROLE=worker). */
  healthOnly?: boolean;
  logger?: boolean | object;
}

const ACTIVE = new Set(['queued', 'extracting', 'classifying', 'evaluating']);
const PREFIX = '^\\d+$';

function summary(s: SubmissionFiles): SubmissionSummary {
  const { prefix, filename, input, output, outputUpdatedAt, job } = s;
  return { prefix, filename, input, output, ...(outputUpdatedAt ? { outputUpdatedAt } : {}), ...(job ? { job } : {}) };
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { cfg, store, queue, provider, skills } = deps;
  const app = Fastify({
    logger: deps.logger ?? { level: process.env.LOG_LEVEL ?? 'info' },
    bodyLimit: 1024 * 1024,
    trustProxy: true,
  });

  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await access(store.dataDir, constants.W_OK);
      return { ok: true, role: cfg.role, queue: queue.kind, provider: provider.name };
    } catch {
      return reply.code(503).send({ ok: false, error: 'DATA_DIR is not writable' });
    }
  });
  if (deps.healthOnly) return app;

  // Optional HTTP Basic auth for deployments without a platform identity
  // layer. Prefer the platform's own SSO in production (Azure Container Apps
  // authentication / App Service Easy Auth, an OIDC proxy, IAP, ...).
  if (cfg.basicAuth) {
    const { user, password } = cfg.basicAuth;
    app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
      if (req.url === '/healthz' || req.url === '/readyz') return;
      const header = req.headers.authorization ?? '';
      const [scheme, encoded] = header.split(' ');
      if (scheme === 'Basic' && encoded) {
        const decoded = Buffer.from(encoded, 'base64').toString('utf8');
        const i = decoded.indexOf(':');
        if (i >= 0 && safeEqual(decoded.slice(0, i), user) && safeEqual(decoded.slice(i + 1), password)) return;
      }
      return reply.code(401).header('WWW-Authenticate', 'Basic realm="CoverageIQ", charset="UTF-8"').send({ error: 'Authentication required' });
    });
  }

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
  });

  await app.register(multipart, { limits: { fileSize: cfg.maxUploadMb * 1024 * 1024, files: 1, fields: 5 } });

  app.get('/api/info', async (): Promise<PlatformInfo> => ({
    version: deps.version,
    provider: provider.name,
    model: provider.model,
    demoMode: provider.demo,
    maxUploadMb: cfg.maxUploadMb,
    rules: skills.rules.map(r => ({ id: r.id, name: r.name, family: r.family })),
  }));

  app.get('/api/submissions', async () => (await store.scan()).map(summary));

  app.get<{ Params: { prefix: string } }>('/api/submissions/:prefix', {
    schema: { params: { type: 'object', properties: { prefix: { type: 'string', pattern: PREFIX } } } },
  }, async (req, reply) => {
    const sub = await store.find(req.params.prefix);
    if (!sub) return reply.code(404).send({ error: 'Unknown submission' });
    let parsed: { coverage: SubmissionDetail['coverage']; flags: SubmissionDetail['flags'] } = { coverage: [], flags: [] };
    if (sub.outputFile) {
      try {
        parsed = parseAnalysisMarkdown((await store.readAnalysis(sub.outputFile)).text);
      } catch {
        return reply.code(500).send({ error: 'Could not read analysis file' });
      }
    }
    const detail: SubmissionDetail = { ...summary(sub), ...parsed };
    reply.header('Cache-Control', 'no-store');
    return detail;
  });

  app.get<{ Params: { prefix: string } }>('/api/submissions/:prefix/pdf', {
    schema: { params: { type: 'object', properties: { prefix: { type: 'string', pattern: PREFIX } } } },
  }, async (req, reply) => {
    const sub = await store.find(req.params.prefix);
    if (!sub?.inputFile) return reply.code(404).send({ error: 'No PDF for this submission' });
    return reply
      .type('application/pdf')
      .header('Content-Disposition', `inline; filename="${sub.inputFile.replace(/"/g, '')}"`)
      .header('Cache-Control', 'private, max-age=300')
      .send(store.pdfStream(sub.inputFile));
  });

  app.get<{ Params: { prefix: string } }>('/api/submissions/:prefix/analysis.md', {
    schema: { params: { type: 'object', properties: { prefix: { type: 'string', pattern: PREFIX } } } },
  }, async (req, reply) => {
    const sub = await store.find(req.params.prefix);
    if (!sub?.outputFile) return reply.code(404).send({ error: 'No analysis for this submission' });
    const { text } = await store.readAnalysis(sub.outputFile);
    return reply
      .type('text/markdown; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${sub.outputFile.replace(/"/g, '')}"`)
      .send(text);
  });

  app.post('/api/submissions', async (req, reply) => {
    let file;
    try {
      file = await req.file();
    } catch {
      return reply.code(400).send({ error: 'Expected a multipart/form-data upload' });
    }
    if (!file) return reply.code(400).send({ error: 'No file uploaded (use form field "file")' });
    let data: Buffer;
    try {
      data = await file.toBuffer();
    } catch (err) {
      if (err instanceof app.multipartErrors.RequestFileTooLargeError) {
        return reply.code(413).send({ error: `The file is larger than ${cfg.maxUploadMb} MB` });
      }
      throw err;
    }
    if (!/\.pdf$/i.test(file.filename) || !looksLikePdf(data)) {
      return reply.code(415).send({ error: 'Only PDF files can be analyzed' });
    }
    const { prefix } = await store.saveUpload(file.filename, data);
    const now = new Date().toISOString();
    const job = await store.updateJob(prefix, { status: 'queued', stage: 'Waiting for a worker', createdAt: now });
    await queue.enqueue(prefix);
    req.log.info({ prefix, bytes: data.length }, 'upload accepted');
    const sub = await store.find(prefix);
    return reply.code(202).send(sub ? summary(sub) : { prefix, job });
  });

  app.post<{ Params: { prefix: string } }>('/api/submissions/:prefix/reanalyze', {
    schema: { params: { type: 'object', properties: { prefix: { type: 'string', pattern: PREFIX } } } },
  }, async (req, reply) => {
    const sub = await store.find(req.params.prefix);
    if (!sub?.inputFile) return reply.code(404).send({ error: 'No PDF for this submission' });
    if (sub.job && ACTIVE.has(sub.job.status)) return reply.code(409).send({ error: 'An analysis is already running for this submission' });
    const now = new Date().toISOString();
    const job = await store.updateJob(sub.prefix, {
      status: 'queued', stage: 'Waiting for a worker', error: undefined, progress: undefined,
      createdAt: sub.job?.createdAt ?? now, startedAt: undefined, finishedAt: undefined,
    });
    await queue.enqueue(sub.prefix);
    return reply.code(202).send({ ...summary(sub), job });
  });

  // Angular build (if present). Unknown non-API GETs fall back to index.html
  // so client-side routes survive a refresh.
  const hasWeb = existsSync(path.join(cfg.webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: cfg.webDir,
      wildcard: false,
      index: ['index.html'],
      cacheControl: false,
      // Angular emits content-hashed bundles: cache those for a long time,
      // but always revalidate index.html so a new deployment is picked up.
      setHeaders: (reply, filePath) => {
        reply.header('Cache-Control', filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable');
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && hasWeb && !req.url.startsWith('/api/')) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not found' });
  });

  return app;
}
