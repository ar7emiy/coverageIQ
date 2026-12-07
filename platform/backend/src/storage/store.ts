// ============================================================================
// Submission storage — the same folder pairing as the POC, on any volume.
//
//   $DATA_DIR/input/{prefix}_{name}.pdf            uploaded policy
//   $DATA_DIR/output/{prefix}_{name}_analysis.md   analysis (markdown contract)
//   $DATA_DIR/jobs/{prefix}.json                   job status (platform only)
//
// The layout deliberately matches the POC's INPUT_DIR / OUTPUT_DIR, so:
//   * existing analyses can be imported by copying files in, and
//   * the POC server can be pointed at $DATA_DIR/input + $DATA_DIR/output.
//
// In the cloud, DATA_DIR is a mounted volume: Azure Files, Amazon EFS,
// Google Filestore, or a Kubernetes PersistentVolume. With more than one
// replica it must be a shared (ReadWriteMany) volume.
// ============================================================================
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { JobInfo, SubmissionSummary } from '@coverageiq/shared';

const INPUT_RE = /^(\d+)_(.+)\.pdf$/i;
const OUTPUT_RE = /^(\d+)_(.+)_analysis\.md$/i;

export interface SubmissionFiles extends SubmissionSummary {
  inputFile?: string;
  outputFile?: string;
}

/** Make a safe, readable name part from an uploaded filename. */
export function sanitizeName(original: string): string {
  const base = path.basename(original).replace(/\.pdf$/i, '').replace(/^\d+_/, '');
  const cleaned = base
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 80);
  return cleaned || 'policy';
}

export class Store {
  readonly inputDir: string;
  readonly outputDir: string;
  readonly jobsDir: string;

  constructor(readonly dataDir: string) {
    this.inputDir = path.join(dataDir, 'input');
    this.outputDir = path.join(dataDir, 'output');
    this.jobsDir = path.join(dataDir, 'jobs');
  }

  async init(): Promise<void> {
    await Promise.all([this.inputDir, this.outputDir, this.jobsDir].map(d => mkdir(d, { recursive: true })));
  }

  private async list(dir: string): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch {
      return [];
    }
  }

  /** Every submission, newest prefix first — same pairing rules as the POC scanner. */
  async scan(): Promise<SubmissionFiles[]> {
    const [inputs, outputs, jobs] = await Promise.all([this.list(this.inputDir), this.list(this.outputDir), this.list(this.jobsDir)]);
    const map = new Map<string, SubmissionFiles>();
    const get = (prefix: string, name: string) => {
      let s = map.get(prefix);
      if (!s) {
        s = { prefix, filename: name, input: false, output: false };
        map.set(prefix, s);
      }
      return s;
    };
    for (const f of inputs) {
      const m = f.match(INPUT_RE);
      if (!m) continue;
      const s = get(m[1], m[2]);
      s.input = true;
      s.inputFile = f;
      s.filename = m[2];
    }
    for (const f of outputs) {
      const m = f.match(OUTPUT_RE);
      if (!m) continue;
      const s = get(m[1], m[2]);
      s.output = true;
      s.outputFile = f;
      try {
        s.outputUpdatedAt = (await stat(path.join(this.outputDir, f))).mtime.toISOString();
      } catch {
        /* removed between readdir and stat */
      }
    }
    for (const f of jobs) {
      const m = f.match(/^(\d+)\.json$/);
      if (!m || !map.has(m[1])) continue;
      const job = await this.readJob(m[1]);
      if (job) map.get(m[1])!.job = job;
    }
    return [...map.values()].sort((a, b) => Number(b.prefix) - Number(a.prefix) || b.prefix.localeCompare(a.prefix));
  }

  async find(prefix: string): Promise<SubmissionFiles | undefined> {
    return (await this.scan()).find(s => s.prefix === prefix);
  }

  /**
   * Reserve the next prefix and write the PDF under it. The O_EXCL create of
   * the input file is the lock: two uploads racing for the same prefix (even
   * from two replicas on a shared volume) cannot both win; the loser retries
   * with the next number.
   */
  async saveUpload(originalName: string, data: Buffer): Promise<{ prefix: string; file: string }> {
    const name = sanitizeName(originalName);
    for (let attempt = 0; attempt < 50; attempt++) {
      const existing = await this.scan();
      const max = existing.reduce((m, s) => Math.max(m, Number(s.prefix) || 0), 0);
      const prefix = String(max + 1 + attempt).padStart(3, '0');
      const file = `${prefix}_${name}.pdf`;
      try {
        const fh = await open(path.join(this.inputDir, file), 'wx');
        try {
          await fh.writeFile(data);
        } finally {
          await fh.close();
        }
        return { prefix, file };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw err;
      }
    }
    throw new Error('Could not allocate a submission number');
  }

  inputPath(file: string): string {
    return path.join(this.inputDir, file);
  }

  pdfStream(file: string) {
    return createReadStream(path.join(this.inputDir, file));
  }

  async readAnalysis(file: string): Promise<{ text: string; mtime: number }> {
    const full = path.join(this.outputDir, file);
    const [text, st] = await Promise.all([readFile(full, 'utf8'), stat(full)]);
    return { text, mtime: st.mtimeMs };
  }

  /** Write via temp file + rename so readers never see a half-written analysis. */
  private async atomicWrite(full: string, content: string): Promise<void> {
    const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, full);
  }

  async writeAnalysis(prefix: string, name: string, markdown: string): Promise<string> {
    const file = `${prefix}_${name}_analysis.md`;
    // Re-runs replace the previous analysis for this prefix (one output per prefix).
    for (const f of await this.list(this.outputDir)) {
      const m = f.match(OUTPUT_RE);
      if (m && m[1] === prefix && f !== file) await unlink(path.join(this.outputDir, f)).catch(() => undefined);
    }
    await this.atomicWrite(path.join(this.outputDir, file), markdown);
    return file;
  }

  async readJob(prefix: string): Promise<JobInfo | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.jobsDir, `${prefix}.json`), 'utf8')) as JobInfo;
    } catch {
      return undefined;
    }
  }

  async writeJob(job: JobInfo): Promise<void> {
    await this.atomicWrite(path.join(this.jobsDir, `${job.prefix}.json`), JSON.stringify(job, null, 2));
  }

  async updateJob(prefix: string, patch: Partial<JobInfo>): Promise<JobInfo> {
    const now = new Date().toISOString();
    const current = (await this.readJob(prefix)) ?? { prefix, status: 'queued' as const, createdAt: now, updatedAt: now };
    const next: JobInfo = { ...current, ...patch, prefix, updatedAt: now };
    await this.writeJob(next);
    return next;
  }
}
