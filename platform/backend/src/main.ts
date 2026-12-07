// ============================================================================
// Entry point. ROLE selects what this container does:
//   all     (default) API + UI + in-process worker — one container, no Redis
//   api     API + UI only; jobs go to Redis (REDIS_URL required)
//   worker  consumes jobs from Redis; serves only /healthz and /readyz
// ============================================================================
import { readFileSync } from 'node:fs';
import { loadConfig } from './config.js';
import { createProvider } from './agent/llm.js';
import { loadSkills } from './agent/skills.js';
import { buildApp } from './api/app.js';
import { AnalysisProcessor } from './jobs/processor.js';
import { InlineQueue, RedisQueue, type JobQueue } from './jobs/queue.js';
import { Store } from './storage/store.js';

const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

async function main(): Promise<void> {
  const cfg = loadConfig();
  if (cfg.role !== 'all' && !cfg.redisUrl) {
    throw new Error(`ROLE=${cfg.role} needs REDIS_URL (separate api/worker containers share work through Redis). Use ROLE=all for a single container.`);
  }
  const store = new Store(cfg.dataDir);
  await store.init();
  const skills = await loadSkills(cfg.skillsDir);
  const provider = await createProvider(cfg);

  // Build the app first so we can use its logger everywhere.
  let queue: JobQueue | undefined;
  const queueProxy: JobQueue = {
    get kind() { return queue!.kind; },
    enqueue: p => queue!.enqueue(p),
    startWorker: (proc, c) => queue!.startWorker(proc, c),
    close: () => queue!.close(),
  };
  const app = await buildApp({ cfg, store, queue: queueProxy, provider, skills, version, healthOnly: cfg.role === 'worker' });
  queue = cfg.redisUrl ? new RedisQueue(cfg.redisUrl, app.log) : new InlineQueue(store, app.log);

  if (cfg.role !== 'api') {
    const processor = new AnalysisProcessor(store, provider, skills, cfg, app.log);
    await queue.startWorker(processor, cfg.workerConcurrency);
  }

  app.log.info({
    version, role: cfg.role, queue: queue.kind, provider: provider.name, model: provider.model,
    demoMode: provider.demo, dataDir: cfg.dataDir, rules: skills.rules.map(r => r.id),
  }, 'CoverageIQ starting');
  if (provider.demo) app.log.warn('No AI provider configured — running in DEMO mode (keyword matching, not a real analysis). Set AZURE_OPENAI_ENDPOINT + AZURE_OPENAI_DEPLOYMENT.');

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await queue!.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: cfg.host, port: cfg.port });
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
