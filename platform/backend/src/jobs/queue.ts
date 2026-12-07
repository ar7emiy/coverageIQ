// ============================================================================
// Job queue — two interchangeable implementations:
//
//   InlineQueue  (default) in-process FIFO with bounded concurrency. One
//                container does everything; jobs interrupted by a restart are
//                re-queued on start-up from their job files.
//   RedisQueue   (REDIS_URL set) BullMQ on any Redis 6.2+ (Azure Cache for
//                Redis, ElastiCache, Memorystore, or a container). Lets you
//                run ROLE=api and ROLE=worker replicas separately and scale
//                workers independently. Requires a shared DATA_DIR volume.
// ============================================================================
import type { FastifyBaseLogger } from 'fastify';
import type { AnalysisProcessor } from './processor.js';
import type { Store } from '../storage/store.js';

export interface JobQueue {
  readonly kind: 'inline' | 'redis';
  enqueue(prefix: string): Promise<void>;
  /** Start consuming jobs in this process (ROLE=all|worker). */
  startWorker(processor: AnalysisProcessor, concurrency: number): Promise<void>;
  close(): Promise<void>;
}

const ACTIVE = new Set(['queued', 'extracting', 'classifying', 'evaluating']);

export class InlineQueue implements JobQueue {
  readonly kind = 'inline' as const;
  private pending: string[] = [];
  private running = new Set<string>();
  private processor?: AnalysisProcessor;
  private concurrency = 1;
  private idle: (() => void)[] = [];

  constructor(private readonly store: Store, private readonly log: FastifyBaseLogger) {}

  async enqueue(prefix: string): Promise<void> {
    if (this.pending.includes(prefix) || this.running.has(prefix)) return;
    this.pending.push(prefix);
    this.pump();
  }

  async startWorker(processor: AnalysisProcessor, concurrency: number): Promise<void> {
    this.processor = processor;
    this.concurrency = Math.max(1, concurrency);
    // Recover jobs that were in flight when the container stopped.
    for (const s of await this.store.scan()) {
      if (s.job && ACTIVE.has(s.job.status) && s.input) {
        this.log.info({ prefix: s.prefix }, 're-queueing interrupted job');
        await this.store.updateJob(s.prefix, { status: 'queued', stage: 'Re-queued after restart' });
        await this.enqueue(s.prefix);
      }
    }
    this.pump();
  }

  private pump(): void {
    if (!this.processor) return;
    while (this.running.size < this.concurrency && this.pending.length) {
      const prefix = this.pending.shift()!;
      this.running.add(prefix);
      this.processor
        .process(prefix)
        .catch(err => this.log.error({ prefix, err }, 'job crashed'))
        .finally(() => {
          this.running.delete(prefix);
          this.pump();
          if (!this.running.size && !this.pending.length) this.idle.splice(0).forEach(r => r());
        });
    }
  }

  /** Resolves when no job is pending or running (used by tests). */
  drained(): Promise<void> {
    if (!this.running.size && !this.pending.length) return Promise.resolve();
    return new Promise(r => this.idle.push(r));
  }

  async close(): Promise<void> {
    this.pending = [];
  }
}

export class RedisQueue implements JobQueue {
  readonly kind = 'redis' as const;
  private queue?: import('bullmq').Queue;
  private worker?: import('bullmq').Worker;
  private static readonly NAME = 'coverageiq-analysis';

  constructor(private readonly url: string, private readonly log: FastifyBaseLogger) {}

  private connection() {
    // maxRetriesPerRequest: null is required by BullMQ workers.
    return { url: this.url, maxRetriesPerRequest: null };
  }

  async enqueue(prefix: string): Promise<void> {
    if (!this.queue) {
      const { Queue } = await import('bullmq');
      this.queue = new Queue(RedisQueue.NAME, { connection: this.connection() });
    }
    await this.queue.add('analyze', { prefix }, {
      jobId: `${prefix}-${Date.now()}`,
      attempts: 2,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: 1000,
      removeOnFail: 1000,
    });
  }

  async startWorker(processor: AnalysisProcessor, concurrency: number): Promise<void> {
    const { Worker } = await import('bullmq');
    this.worker = new Worker(
      RedisQueue.NAME,
      async job => {
        const result = await processor.process(job.data.prefix);
        // Failures are already recorded in the job file; surface them to BullMQ too.
        if (result.status === 'failed') throw new Error(result.error ?? 'analysis failed');
      },
      // Analyses take minutes: a long lock avoids false "stalled" re-runs.
      { connection: this.connection(), concurrency, lockDuration: 10 * 60_000 },
    );
    this.worker.on('failed', (job, err) => this.log.warn({ prefix: job?.data?.prefix, err: err.message }, 'queue job failed'));
    this.log.info({ concurrency }, 'redis worker started');
  }

  async close(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
