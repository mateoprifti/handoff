import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../test/db';
import { createPgBossQueue } from './pgBoss';
import type { RunJob, RunQueue } from './types';

let t: TestDb;
let queue: RunQueue;

beforeAll(async () => {
  t = await createTestDb();
});
afterEach(() => queue?.stop());
afterAll(() => t.drop());

async function until(condition: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the queue');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('pg-boss run queue', () => {
  it('delivers an enqueued job to the handler exactly as sent', async () => {
    queue = createPgBossQueue(t.url);
    const seen: RunJob[] = [];
    await queue.start(async (job) => void seen.push(job), 2);
    await queue.enqueue({ taskId: 1, kind: 'resume', message: 'Use blue.' }, { priority: 0 });
    await until(() => seen.length === 1);
    expect(seen).toEqual([{ taskId: 1, kind: 'resume', message: 'Use blue.' }]);
  });

  it('takes higher-priority jobs first', async () => {
    queue = createPgBossQueue(t.url);
    await queue.enqueue({ taskId: 10, kind: 'start' }, { priority: 0 });
    await queue.enqueue({ taskId: 11, kind: 'start' }, { priority: 5 });
    await queue.enqueue({ taskId: 12, kind: 'start' }, { priority: 2 });
    const order: number[] = [];
    await queue.start(async (job) => void order.push(job.taskId), 1);
    await until(() => order.length === 3);
    expect(order).toEqual([11, 12, 10]);
  });

  it('never runs more jobs at once than the concurrency limit', async () => {
    queue = createPgBossQueue(t.url);
    let running = 0;
    let peak = 0;
    let done = 0;
    await queue.start(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 150));
      running -= 1;
      done += 1;
    }, 2);
    for (let i = 20; i < 25; i++) await queue.enqueue({ taskId: i, kind: 'start' }, { priority: 0 });
    await until(() => done === 5);
    expect(peak).toBe(2);
  });

  it('a handler that throws is not retried and does not stop the queue', async () => {
    queue = createPgBossQueue(t.url);
    const attempts: number[] = [];
    await queue.start(async (job) => {
      attempts.push(job.taskId);
      if (job.taskId === 30) throw new Error('boom');
    }, 1);
    await queue.enqueue({ taskId: 30, kind: 'start' }, { priority: 1 });
    await queue.enqueue({ taskId: 31, kind: 'start' }, { priority: 0 });
    await until(() => attempts.includes(31));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(attempts).toEqual([30, 31]);
  });

  it('jobs enqueued before a restart are still delivered afterwards', async () => {
    queue = createPgBossQueue(t.url);
    await queue.enqueue({ taskId: 40, kind: 'start' }, { priority: 0 });
    await queue.stop();

    queue = createPgBossQueue(t.url);
    const seen: number[] = [];
    await queue.start(async (job) => void seen.push(job.taskId), 1);
    await until(() => seen.includes(40));
  });
});
