import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import type { Job, JobKind, JobProgress, JobStatus } from '@tc/shared';
import { config } from '../config.js';
import { CanceledError } from './runner.js';

export interface JobContext {
  onProgress: (p: JobProgress) => void;
  signal: AbortSignal;
}

export interface JobSpec {
  kind: JobKind;
  class: 'heavy' | 'light';
  sessionId?: string;
  segmentId?: string;
  sourceId?: string;
  variantId?: string;
  dependsOn?: string[];
  run: (ctx: JobContext) => Promise<void>;
}

interface InternalJob extends Job {
  run: (ctx: JobContext) => Promise<void>;
  abort: AbortController;
}

/**
 * Dependency-chained scheduler with per-weight-class concurrency.
 * Heavy jobs (encodes, metrics) default to 1 at a time — a single ffmpeg
 * already saturates all cores and serializing gives honest ETAs.
 * Emits 'job' with a public Job snapshot on every state change.
 */
export class JobQueue extends EventEmitter {
  private jobs = new Map<string, InternalJob>();
  private running = { heavy: 0, light: 0 };

  add(spec: JobSpec): Job {
    const job: InternalJob = {
      id: crypto.randomUUID().slice(0, 8),
      createdAt: Date.now(),
      kind: spec.kind,
      class: spec.class,
      sessionId: spec.sessionId,
      segmentId: spec.segmentId,
      sourceId: spec.sourceId,
      variantId: spec.variantId,
      dependsOn: spec.dependsOn ?? [],
      status: 'queued',
      run: spec.run,
      abort: new AbortController(),
    };
    this.jobs.set(job.id, job);
    this.emitJob(job);
    queueMicrotask(() => this.schedule());
    return this.snapshot(job);
  }

  get(id: string): Job | undefined {
    const j = this.jobs.get(id);
    return j ? this.snapshot(j) : undefined;
  }

  list(): Job[] {
    return [...this.jobs.values()].map((j) => this.snapshot(j));
  }

  cancel(id: string): void {
    const j = this.jobs.get(id);
    if (!j) return;
    if (j.status === 'queued') {
      this.setStatus(j, 'canceled');
      this.failDependents(j.id, 'dependency canceled');
      this.schedule();
    } else if (j.status === 'running') {
      j.abort.abort();
    }
  }

  cancelWhere(pred: (j: Job) => boolean): void {
    for (const j of [...this.jobs.values()]) {
      if ((j.status === 'queued' || j.status === 'running') && pred(this.snapshot(j))) {
        this.cancel(j.id);
      }
    }
  }

  /** drop finished jobs belonging to a session (cleanup on session delete) */
  prune(pred: (j: Job) => boolean): void {
    for (const [id, j] of [...this.jobs.entries()]) {
      if (j.status !== 'queued' && j.status !== 'running' && pred(this.snapshot(j))) {
        this.jobs.delete(id);
      }
    }
  }

  private snapshot(j: InternalJob): Job {
    const { run: _run, abort: _abort, ...pub } = j;
    return structuredClone(pub);
  }

  private emitJob(j: InternalJob) {
    this.emit('job', this.snapshot(j));
  }

  private setStatus(j: InternalJob, status: JobStatus, error?: string, errorTail?: string[]) {
    j.status = status;
    if (error !== undefined) j.error = error;
    if (errorTail !== undefined) j.errorTail = errorTail;
    this.emitJob(j);
  }

  private failDependents(failedId: string, reason: string) {
    for (const j of this.jobs.values()) {
      if (j.status === 'queued' && j.dependsOn.includes(failedId)) {
        this.setStatus(j, 'canceled', reason);
        this.failDependents(j.id, reason);
      }
    }
  }

  private depsSatisfied(j: InternalJob): 'ready' | 'waiting' | 'blocked' {
    for (const depId of j.dependsOn) {
      const dep = this.jobs.get(depId);
      if (!dep) return 'blocked';
      if (dep.status === 'failed' || dep.status === 'canceled') return 'blocked';
      if (dep.status !== 'done') return 'waiting';
    }
    return 'ready';
  }

  private schedule() {
    for (const j of this.jobs.values()) {
      if (j.status !== 'queued') continue;
      const deps = this.depsSatisfied(j);
      if (deps === 'blocked') {
        this.setStatus(j, 'canceled', 'dependency failed');
        continue;
      }
      if (deps === 'waiting') continue;
      const cls = j.class;
      if (this.running[cls] >= config.concurrency[cls]) continue;
      this.start(j);
    }
  }

  private start(j: InternalJob) {
    this.running[j.class]++;
    j.status = 'running';
    this.emitJob(j);

    const ctx: JobContext = {
      signal: j.abort.signal,
      onProgress: (p) => {
        j.progress = p;
        this.emitJob(j);
      },
    };

    j.run(ctx).then(
      () => {
        this.running[j.class]--;
        this.setStatus(j, 'done');
        this.schedule();
      },
      (err: unknown) => {
        this.running[j.class]--;
        if (err instanceof CanceledError || j.abort.signal.aborted) {
          this.setStatus(j, 'canceled');
          this.failDependents(j.id, 'dependency canceled');
        } else {
          const e = err as Error & { stderrTail?: string[] };
          this.setStatus(j, 'failed', e.message, e.stderrTail);
          this.failDependents(j.id, 'dependency failed');
        }
        this.schedule();
      },
    );
  }
}

export const queue = new JobQueue();
