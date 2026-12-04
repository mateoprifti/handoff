import { TransitionError, type TaskStatus } from '@handoff/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runs, taskEvents, tasks, type Project, type User } from '../db/schema';
import type { RunJob } from '../queue/types';
import { boardChannel, createHub, taskChannel, type HubEvent } from '../sse/hub';
import { createTestDb, insertProject, insertTask, insertUser, type TestDb } from '../test/db';
import { RETRY_MESSAGE, createTaskService, type TaskService } from './service';

let t: TestDb;
let user: User;
let project: Project;
let service: TaskService;
let enqueued: { job: RunJob; priority: number }[];
let cancelled: number[];
let removed: number[];
let published: { channel: string; event: HubEvent }[];

beforeAll(async () => {
  t = await createTestDb();
  user = await insertUser(t.db);
  project = await insertProject(t.db);
});
afterAll(() => t.drop());

beforeEach(() => {
  enqueued = [];
  cancelled = [];
  removed = [];
  published = [];
  const hub = createHub();
  const realPublish = hub.publish;
  hub.publish = (channel, event) => {
    published.push({ channel, event });
    realPublish(channel, event);
  };
  service = createTaskService({
    db: t.db,
    hub,
    effects: {
      enqueueRun: async (job, opts) => void enqueued.push({ job, priority: opts.priority }),
      cancelRun: (taskId) => void cancelled.push(taskId),
      removeWorktree: (taskId) => void removed.push(taskId),
    },
  });
});

const newTask = (status: TaskStatus = 'backlog', extra: Partial<typeof tasks.$inferInsert> = {}) =>
  insertTask(t.db, { projectId: project.id, createdBy: user.id, status, ...extra });

const events = (taskId: number) =>
  t.db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId)).orderBy(taskEvents.id);

describe('applyEvent', () => {
  it('start: queues the task, records who did it, enqueues a start run at the task priority', async () => {
    const task = await newTask('backlog', { priority: 3 });
    const result = await service.applyEvent(task.id, { type: 'start' }, user.id);

    expect(result).toMatchObject({ id: task.id, status: 'queued' });
    expect(await events(task.id)).toMatchObject([
      { event: 'start', fromStatus: 'backlog', toStatus: 'queued', actorId: user.id },
    ]);
    expect(enqueued).toEqual([{ job: { taskId: task.id, kind: 'start' }, priority: 3 }]);
  });

  it('tells the board and the task stream about the change', async () => {
    const task = await newTask();
    await service.applyEvent(task.id, { type: 'start' }, user.id);
    expect(published.map((p) => p.channel).sort()).toEqual(
      [boardChannel(project.id), taskChannel(task.id)].sort(),
    );
    expect(published[0]!.event).toMatchObject({
      type: 'task.updated',
      data: { id: task.id, status: 'queued' },
    });
  });

  it('approving reviewed work asks for its copy of the code to be removed', async () => {
    const task = await newTask('review');
    expect(await service.applyEvent(task.id, { type: 'approve' }, user.id)).toMatchObject({ status: 'done' });
    expect(removed).toEqual([task.id]);
  });

  it('a refused transition changes nothing and has no side effects', async () => {
    const task = await newTask('done');
    const result = await service.applyEvent(task.id, { type: 'start' }, user.id);

    expect(result).toBeInstanceOf(TransitionError);
    const [row] = await t.db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(row!.status).toBe('done');
    expect(await events(task.id)).toEqual([]);
    expect(enqueued).toEqual([]);
    expect(published).toEqual([]);
  });

  it('an unknown task is null', async () => {
    expect(await service.applyEvent(999_999, { type: 'start' }, user.id)).toBeNull();
  });

  it('two people pressing Start at once queue one run, not two', async () => {
    const task = await newTask();
    const results = await Promise.all([
      service.applyEvent(task.id, { type: 'start' }, user.id),
      service.applyEvent(task.id, { type: 'start' }, user.id),
    ]);
    expect(results.filter((r) => r instanceof TransitionError)).toHaveLength(1);
    expect(enqueued).toHaveLength(1);
    expect(await events(task.id)).toHaveLength(1);
  });

  it('error: records the reason; the runner (no person) is the actor', async () => {
    const task = await newTask('running');
    await service.applyEvent(task.id, { type: 'error', reason: 'exit code 1' }, null);
    expect(await events(task.id)).toMatchObject([
      { event: 'error', toStatus: 'failed', actorId: null, detail: { reason: 'exit code 1' } },
    ]);
  });

  it('cancel while running: fails the task with reason cancelled and stops the run', async () => {
    const task = await newTask('running');
    const result = await service.applyEvent(task.id, { type: 'cancel' }, user.id);
    expect(result).toMatchObject({ status: 'failed' });
    expect(cancelled).toEqual([task.id]);
    expect(await events(task.id)).toMatchObject([{ event: 'cancel', detail: { reason: 'cancelled' } }]);
  });

  it('retry with no earlier session starts fresh', async () => {
    const task = await newTask('failed');
    await service.applyEvent(task.id, { type: 'retry' }, user.id);
    expect(enqueued).toEqual([{ job: { taskId: task.id, kind: 'start' }, priority: 0 }]);
  });

  it('retry after a run that has a session resumes that session', async () => {
    const task = await newTask('failed');
    await t.db.insert(runs).values({
      taskId: task.id,
      kind: 'start',
      agent: 'claude',
      runToken: `tok-${task.id}`,
      status: 'failed',
      sessionId: 'sess-9',
    });
    await service.applyEvent(task.id, { type: 'retry' }, user.id);
    expect(enqueued).toEqual([
      { job: { taskId: task.id, kind: 'resume', message: RETRY_MESSAGE }, priority: 0 },
    ]);
  });

  it('answer: resumes with the answer as the message', async () => {
    const task = await newTask('needs_input');
    await service.applyEvent(task.id, { type: 'answer', message: 'Blue' }, user.id);
    expect(enqueued).toEqual([
      { job: { taskId: task.id, kind: 'resume', message: 'Blue' }, priority: 0 },
    ]);
  });

  it('approving a plan switches the task to build mode before resuming', async () => {
    const task = await newTask('plan_review', { mode: 'plan' });
    const result = await service.applyEvent(task.id, { type: 'approve' }, user.id);
    expect(result).toMatchObject({ status: 'queued', mode: 'build' });
    expect(enqueued[0]!.job).toMatchObject({ kind: 'resume' });
  });

  it('if the run cannot be queued, the task is marked failed rather than left stuck in queued', async () => {
    const task = await newTask();
    const failing = createTaskService({
      db: t.db,
      hub: createHub(),
      effects: {
        enqueueRun: async () => {
          throw new Error('queue is down');
        },
        cancelRun: () => {},
      },
    });
    const result = await failing.applyEvent(task.id, { type: 'start' }, user.id);
    expect(result).toMatchObject({ status: 'failed' });
    expect((await events(task.id)).at(-1)).toMatchObject({
      event: 'error',
      detail: { reason: 'Could not queue the run: queue is down' },
    });
  });
});
