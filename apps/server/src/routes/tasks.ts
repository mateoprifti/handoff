import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  DEV_ONLY_TASK_FIELDS,
  TASK_STATUSES,
  TransitionError,
  columnForStatus,
  commentSchema,
  eventForMove,
  moveTaskSchema,
  requestChangesSchema,
  updateTaskSchema,
  type BoardColumn,
  type TaskEvent,
} from '@handoff/shared';
import { and, asc, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  attachments,
  comments,
  progressUpdates,
  projects,
  questions,
  runs,
  taskEvents,
  tasks,
  users,
  type Task,
} from '../db/schema';
import { findTask, requireDev } from '../http/access';
import { fail, notFound, readBody, type AppContext, type AppDeps, type AppEnv } from '../http/context';
import { taskChannel } from '../sse/hub';
import { positionForIndex } from '../tasks/position';
import { publicAttachment } from './attachments';

const run = promisify(execFile);
const MAX_DIFF_CHARS = 500_000;

const ACTIONS: Record<string, TaskEvent> = {
  start: { type: 'start' },
  cancel: { type: 'cancel' },
  retry: { type: 'retry' },
  approve: { type: 'approve' },
};

const statusesIn = (column: BoardColumn) => TASK_STATUSES.filter((s) => columnForStatus(s) === column);

export function taskRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();

  async function apply(c: AppContext, task: Task, event: TaskEvent): Promise<Task | Response> {
    const result = await deps.tasks.applyEvent(task.id, event, c.get('user').id);
    if (result === null) return notFound(c);
    if (result instanceof TransitionError) return fail(c, 'invalid_transition', result.message);
    return result;
  }

  app.get('/tasks/:id', async (c) => {
    const user = c.get('user');
    const task = await findTask(db, user, c.req.param('id'));
    if (!task) return notFound(c);

    const [taskComments, taskQuestions, history, progress, files, [lastSummary], [project]] = await Promise.all([
      db
        .select({ id: comments.id, body: comments.body, author: users.name, createdAt: comments.createdAt })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.userId))
        .where(eq(comments.taskId, task.id))
        .orderBy(asc(comments.createdAt)),
      db
        .select({
          id: questions.id,
          question: questions.question,
          options: questions.options,
          answer: questions.answer,
          answeredAt: questions.answeredAt,
          createdAt: questions.createdAt,
        })
        .from(questions)
        .where(eq(questions.taskId, task.id))
        .orderBy(asc(questions.createdAt)),
      db
        .select({
          event: taskEvents.event,
          fromStatus: taskEvents.fromStatus,
          toStatus: taskEvents.toStatus,
          actor: users.name, // null = the agent runner
          detail: taskEvents.detail,
          createdAt: taskEvents.createdAt,
        })
        .from(taskEvents)
        .leftJoin(users, eq(users.id, taskEvents.actorId))
        .where(eq(taskEvents.taskId, task.id))
        .orderBy(asc(taskEvents.id)),
      db
        .select({ id: progressUpdates.id, summary: progressUpdates.summary, createdAt: progressUpdates.createdAt })
        .from(progressUpdates)
        .where(eq(progressUpdates.taskId, task.id))
        .orderBy(asc(progressUpdates.id)),
      db.select().from(attachments).where(eq(attachments.taskId, task.id)).orderBy(asc(attachments.createdAt)),
      db
        .select({ summary: runs.summary })
        .from(runs)
        .where(and(eq(runs.taskId, task.id), isNotNull(runs.summary)))
        .orderBy(desc(runs.startedAt))
        .limit(1),
      db.select().from(projects).where(eq(projects.id, task.projectId)),
    ]);

    // Derived, plain-language facts the card shows without the reader digging through history.
    const last = history.at(-1);
    const detail = (last?.detail ?? {}) as { reason?: string; notes?: string[] };
    return c.json({
      task,
      comments: taskComments,
      questions: taskQuestions,
      history,
      progress,
      attachments: files.map(publicAttachment),
      /** The agent's final message of its latest run: what it did, or its plan. */
      summary: lastSummary?.summary ?? null,
      failure: task.status === 'failed' ? (detail.reason ?? null) : null,
      notes: task.status === 'review' ? (detail.notes ?? []) : [],
      ...(user.role === 'dev' && project
        ? { dev: { worktreePath: join(project.worktreesRoot, project.slug, String(task.id)) } }
        : {}),
    });
  });

  app.patch('/tasks/:id', async (c) => {
    const user = c.get('user');
    const task = await findTask(db, user, c.req.param('id'));
    if (!task) return notFound(c);
    const body = await readBody(c, updateTaskSchema);
    if ('response' in body) return body.response;

    if (user.role !== 'dev' && DEV_ONLY_TASK_FIELDS.some((field) => field in body.data)) {
      return fail(c, 'forbidden', 'Only developers can change the agent, model or mode');
    }
    const [updated] = await db.update(tasks).set(body.data).where(eq(tasks.id, task.id)).returning();
    deps.tasks.announce(updated!);
    return c.json(updated);
  });

  app.post('/tasks/:id/move', async (c) => {
    const found = await findTask(db, c.get('user'), c.req.param('id'));
    if (!found) return notFound(c);
    const body = await readBody(c, moveTaskSchema);
    if ('response' in body) return body.response;
    const { column, index } = body.data;

    // Changing column is a state-machine event (or refused); the position is separate.
    const event = eventForMove(found.status, column);
    if (event instanceof TransitionError) return fail(c, 'invalid_transition', event.message);
    let task = found;
    if (event) {
      const applied = await apply(c, found, event);
      if (applied instanceof Response) return applied;
      task = applied;
    }

    const moved = await db.transaction(async (tx) => {
      const others = await tx
        .select({ id: tasks.id, position: tasks.position })
        .from(tasks)
        .where(
          and(
            eq(tasks.projectId, task.projectId),
            inArray(tasks.status, statusesIn(column)),
            ne(tasks.id, task.id),
          ),
        )
        .orderBy(asc(tasks.position), asc(tasks.id))
        .for('update');

      const position = positionForIndex(others.map((o) => o.position), index);
      if (position !== null) {
        const [row] = await tx.update(tasks).set({ position }).where(eq(tasks.id, task.id)).returning();
        return row!;
      }
      // No room between the neighbours: renumber the whole column with the card in place.
      const ids = others.map((o) => o.id);
      ids.splice(Math.min(index, ids.length), 0, task.id);
      let row = task;
      for (const [i, id] of ids.entries()) {
        const [updated] = await tx.update(tasks).set({ position: i }).where(eq(tasks.id, id)).returning();
        if (id === task.id) row = updated!;
      }
      return row;
    });

    deps.tasks.announce(moved);
    return c.json(moved);
  });

  app.post('/tasks/:id/request-changes', async (c) => {
    const user = c.get('user');
    const task = await findTask(db, user, c.req.param('id'));
    if (!task) return notFound(c);
    // The body is optional: no note parks the task; a note sends it back to the agent.
    let message: string | undefined;
    if (c.req.header('content-type')?.includes('application/json')) {
      const body = await readBody(c, requestChangesSchema);
      if ('response' in body) return body.response;
      message = body.data.message || undefined;
    }

    const result = await apply(c, task, { type: 'request_changes', message });
    if (result instanceof Response) return result;
    if (message) {
      // Keep what was asked for visible in the conversation on the card.
      const [comment] = await db.insert(comments).values({ taskId: task.id, userId: user.id, body: message }).returning();
      deps.hub.publish(taskChannel(task.id), {
        type: 'comment.created',
        data: { id: comment!.id, body: comment!.body, author: user.name, createdAt: comment!.createdAt },
      });
    }
    return c.json(result);
  });

  // Dev view (SPEC §7): what the agent changed, including work it has not committed yet.
  app.get('/tasks/:id/diff', requireDev, async (c) => {
    const task = await findTask(db, c.get('user'), c.req.param('id'));
    if (!task) return notFound(c);
    const [project] = await db.select().from(projects).where(eq(projects.id, task.projectId));
    const worktree = project ? join(project.worktreesRoot, project.slug, String(task.id)) : '';
    if (!project || !existsSync(worktree)) return c.json({ diff: '', truncated: false });

    const git = async (...args: string[]) =>
      (await run('git', ['-C', worktree, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;
    try {
      const base = (await git('merge-base', project.defaultBranch, 'HEAD')).trim();
      const untracked = (await git('ls-files', '--others', '--exclude-standard')).trim();
      const diff =
        (await git('diff', base)) + (untracked ? `\nNew files not committed yet:\n${untracked}\n` : '');
      return c.json({ diff: diff.slice(0, MAX_DIFF_CHARS), truncated: diff.length > MAX_DIFF_CHARS });
    } catch (error) {
      console.error(`diff for task ${task.id} failed:`, error);
      return c.json({ diff: '', truncated: false });
    }
  });

  app.post('/tasks/:id/:action{start|cancel|retry|approve}', async (c) => {
    const task = await findTask(db, c.get('user'), c.req.param('id'));
    if (!task) return notFound(c);
    const result = await apply(c, task, ACTIONS[c.req.param('action')]!);
    return result instanceof Response ? result : c.json(result);
  });

  app.post('/tasks/:id/comments', async (c) => {
    const user = c.get('user');
    const task = await findTask(db, user, c.req.param('id'));
    if (!task) return notFound(c);
    const body = await readBody(c, commentSchema);
    if ('response' in body) return body.response;

    const [comment] = await db
      .insert(comments)
      .values({ taskId: task.id, userId: user.id, body: body.data.body })
      .returning();
    const payload = { id: comment!.id, body: comment!.body, author: user.name, createdAt: comment!.createdAt };
    deps.hub.publish(taskChannel(task.id), { type: 'comment.created', data: payload });
    return c.json(payload, 201);
  });

  return app;
}
