import { TransitionError, transition, type SideEffect, type TaskEvent } from '@handoff/shared';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { runs, taskEvents, tasks, type Task } from '../db/schema';
import type { RunJob } from '../queue/types';
import { boardChannel, taskChannel, type Hub } from '../sse/hub';

export const RETRY_MESSAGE = 'The previous run stopped before finishing. Continue the task from where you left off.';

/** What the state machine's side effects need from the rest of the system. */
export interface TaskEffects {
  enqueueRun(job: RunJob, opts: { priority: number }): Promise<void>;
  cancelRun(taskId: number): void;
  /** Deletes the task's worktree (not its branch). Fire and forget; must not throw. */
  removeWorktree?(taskId: number): void;
}

export interface TaskService {
  /**
   * The only way a task's status changes. Runs the event through the state machine, stores the
   * new status and an audit row together, then carries out the side effects.
   * `actorId` is null when the runner, not a person, caused the event.
   * Returns the updated task, the refusal, or null if the task does not exist.
   */
  applyEvent(
    taskId: number,
    event: TaskEvent,
    actorId: string | null,
  ): Promise<Task | TransitionError | null>;
  /** Tell board and task streams that a task changed in some way other than its status. */
  announce(task: Task): void;
}

function detailFor(event: TaskEvent): Record<string, unknown> | null {
  if (event.type === 'error') return { reason: event.reason };
  if (event.type === 'cancel') return { reason: 'cancelled' };
  if (event.type === 'finished' && event.notes?.length) return { notes: event.notes };
  return null;
}

export function createTaskService(deps: {
  db: Db;
  hub: Hub;
  effects: TaskEffects;
  /** Called after every status change (e.g. to notify people). Must not throw. */
  onTransition?: (task: Task, event: TaskEvent) => void;
}): TaskService {
  const { db, hub, effects } = deps;

  function announce(task: Task) {
    const event = { type: 'task.updated', data: task };
    hub.publish(boardChannel(task.projectId), event);
    hub.publish(taskChannel(task.id), event);
  }

  async function jobFor(
    task: Task,
    effect: Extract<SideEffect, { type: 'enqueue_run' }>,
  ): Promise<RunJob> {
    if (effect.kind === 'start') return { taskId: task.id, kind: 'start' };
    if (effect.kind === 'resume') {
      return { taskId: task.id, kind: 'resume', message: effect.message };
    }
    const [withSession] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.taskId, task.id), isNotNull(runs.sessionId)))
      .orderBy(desc(runs.startedAt))
      .limit(1);
    return withSession
      ? { taskId: task.id, kind: 'resume', message: RETRY_MESSAGE }
      : { taskId: task.id, kind: 'start' };
  }

  async function applyEvent(
    taskId: number,
    event: TaskEvent,
    actorId: string | null,
  ): Promise<Task | TransitionError | null> {
    const outcome = await db.transaction(async (tx) => {
      // Row lock: two requests for the same task are decided one after the other.
      const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for('update');
      if (!current) return null;

      const result = transition(current, event);
      if (result instanceof TransitionError) return result;

      const mode = result.sideEffects.find((effect) => effect.type === 'set_mode')?.mode;
      const [updated] = await tx
        .update(tasks)
        .set({ status: result.status, ...(mode ? { mode } : {}) })
        .where(eq(tasks.id, taskId))
        .returning();
      await tx.insert(taskEvents).values({
        taskId,
        event: event.type,
        fromStatus: current.status,
        toStatus: result.status,
        actorId,
        detail: detailFor(event),
      });
      return { task: updated!, sideEffects: result.sideEffects };
    });

    if (outcome === null || outcome instanceof TransitionError) return outcome;
    const { task, sideEffects } = outcome;
    announce(task);
    try {
      deps.onTransition?.(task, event);
    } catch (error) {
      console.error('onTransition failed:', error);
    }

    for (const effect of sideEffects) {
      if (effect.type === 'cancel_run') effects.cancelRun(task.id);
      if (effect.type === 'remove_worktree') effects.removeWorktree?.(task.id);
      if (effect.type === 'enqueue_run') {
        try {
          await effects.enqueueRun(await jobFor(task, effect), { priority: task.priority });
        } catch (error) {
          // The status is already committed; without a job the task would sit in "queued" forever.
          const reason = `Could not queue the run: ${(error as Error).message}`;
          const failed = await applyEvent(task.id, { type: 'error', reason }, null);
          return failed ?? task;
        }
      }
    }
    return task;
  }

  return { applyEvent, announce };
}
