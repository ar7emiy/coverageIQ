// ============================================================================
// One analysis job: PDF -> text (+OCR) -> agent pipeline -> markdown file.
// Writes progress into $DATA_DIR/jobs/{prefix}.json as it goes, which is what
// the UI polls. Safe to re-run for the same prefix (re-analysis).
// ============================================================================
import { renderAnalysisMarkdown, type JobInfo } from '@coverageiq/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import { addUsage, emptyUsage, type LlmProvider } from '../agent/llm.js';
import { runAnalysis } from '../agent/pipeline.js';
import type { SkillSet } from '../agent/skills.js';
import { extractDocument } from '../pdf/extract.js';
import type { Store } from '../storage/store.js';

export class AnalysisProcessor {
  constructor(
    private readonly store: Store,
    private readonly provider: LlmProvider,
    private readonly skills: SkillSet,
    private readonly cfg: Config,
    private readonly log: FastifyBaseLogger,
  ) {}

  async process(prefix: string): Promise<JobInfo> {
    // Progress writes are serialized so an older update can't land last.
    let writes: Promise<unknown> = Promise.resolve();
    const update = (patch: Partial<JobInfo>) => (writes = writes.then(() => this.store.updateJob(prefix, patch)));
    const usage = emptyUsage();
    const started = Date.now();

    try {
      const sub = await this.store.find(prefix);
      if (!sub?.inputFile) throw new Error(`No PDF found for submission ${prefix}`);
      await update({
        status: 'extracting', stage: 'Reading PDF', startedAt: new Date().toISOString(),
        finishedAt: undefined, error: undefined, progress: undefined, ruleErrors: undefined, verification: undefined,
        provider: this.provider.name, model: this.provider.model,
      });

      const doc = await extractDocument(this.store.inputPath(sub.inputFile), {
        ...this.cfg.pdf,
        maxPages: this.cfg.maxPages,
        ocr: this.provider.demo
          ? undefined
          : async (png, page) => {
              const r = await this.provider.transcribePage(png, page);
              addUsage(usage, r.usage);
              return r.text;
            },
        onProgress: stage => void update({ stage }),
      });
      for (const w of doc.warnings) this.log.warn({ prefix }, w);
      await update({ pageCount: doc.pageCount, ocrPages: doc.ocrPages });

      const result = await runAnalysis(doc, {
        provider: this.provider,
        skills: this.skills,
        concurrency: this.cfg.llm.concurrency,
        maxDocumentChars: this.cfg.maxDocumentChars,
        onProgress: p => void update({ status: p.stage, stage: p.message, progress: p.total !== undefined ? { done: p.done ?? 0, total: p.total } : undefined }),
      });
      addUsage(usage, result.usage);

      await this.store.writeAnalysis(prefix, sub.filename, renderAnalysisMarkdown(result.analysis));
      await writes;
      const job = await this.store.updateJob(prefix, {
        status: 'complete',
        stage: doc.warnings.length ? doc.warnings.join('; ') : undefined,
        finishedAt: new Date().toISOString(),
        usage,
        verification: result.verification,
        ruleErrors: result.ruleErrors.length ? result.ruleErrors : undefined,
      });
      this.log.info({ prefix, ms: Date.now() - started, usage, verification: result.verification, flags: result.analysis.flags.length }, 'analysis complete');
      return job;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.error({ prefix, err }, 'analysis failed');
      await writes.catch(() => undefined);
      return this.store.updateJob(prefix, { status: 'failed', error: message, stage: undefined, finishedAt: new Date().toISOString(), usage });
    }
  }
}
