import { describe, expect, it } from 'vitest';
import { JobQueue } from '../src/jobs/queue.js';

const tick = () => new Promise((r) => setTimeout(r, 10));

function waitFor(q: JobQueue, pred: () => boolean, ms = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const check = () => {
      if (pred()) return resolve();
      if (Date.now() - t0 > ms) return reject(new Error('timeout'));
      setTimeout(check, 5);
    };
    check();
  });
}

describe('JobQueue', () => {
  it('runs dependencies before dependents', async () => {
    const q = new JobQueue();
    const order: string[] = [];
    const a = q.add({ kind: 'mezzanine', class: 'heavy', run: async () => { await tick(); order.push('a'); } });
    q.add({ kind: 'encode', class: 'heavy', dependsOn: [a.id], run: async () => { order.push('b'); } });
    await waitFor(q, () => order.length === 2);
    expect(order).toEqual(['a', 'b']);
  });

  it('respects heavy concurrency of 1', async () => {
    const q = new JobQueue();
    let running = 0;
    let maxRunning = 0;
    let done = 0;
    for (let i = 0; i < 3; i++) {
      q.add({
        kind: 'encode', class: 'heavy',
        run: async () => {
          running++;
          maxRunning = Math.max(maxRunning, running);
          await tick();
          running--;
          done++;
        },
      });
    }
    await waitFor(q, () => done === 3);
    expect(maxRunning).toBe(1);
  });

  it('cancels dependents when a dependency fails', async () => {
    const q = new JobQueue();
    const a = q.add({ kind: 'mezzanine', class: 'heavy', run: async () => { throw new Error('boom'); } });
    const b = q.add({ kind: 'encode', class: 'heavy', dependsOn: [a.id], run: async () => {} });
    const c = q.add({ kind: 'metrics', class: 'heavy', dependsOn: [b.id], run: async () => {} });
    await waitFor(q, () => q.get(c.id)?.status === 'canceled');
    expect(q.get(a.id)?.status).toBe('failed');
    expect(q.get(a.id)?.error).toContain('boom');
    expect(q.get(b.id)?.status).toBe('canceled');
    expect(q.get(c.id)?.status).toBe('canceled');
  });

  it('cancels queued jobs and their dependents', async () => {
    const q = new JobQueue();
    // occupy the heavy slot so the next job stays queued
    let release: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    q.add({ kind: 'encode', class: 'heavy', run: () => gate });
    const b = q.add({ kind: 'encode', class: 'heavy', run: async () => {} });
    const c = q.add({ kind: 'metrics', class: 'heavy', dependsOn: [b.id], run: async () => {} });
    q.cancel(b.id);
    await waitFor(q, () => q.get(c.id)?.status === 'canceled');
    expect(q.get(b.id)?.status).toBe('canceled');
    release!();
  });

  it('aborts running jobs via signal', async () => {
    const q = new JobQueue();
    const a = q.add({
      kind: 'encode', class: 'heavy',
      run: (ctx) => new Promise((_res, rej) => {
        ctx.signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
      }),
    });
    await waitFor(q, () => q.get(a.id)?.status === 'running');
    q.cancel(a.id);
    await waitFor(q, () => q.get(a.id)?.status === 'canceled');
  });
});
