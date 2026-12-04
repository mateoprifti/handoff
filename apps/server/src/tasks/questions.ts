import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { questions, tasks, type Task } from '../db/schema';
import type { TaskService } from './service';

/**
 * If the task is waiting for answers and none are missing anymore, resume the agent with the
 * questions of the latest round and their answers. Called after an answer is saved, and by the
 * runner when a run ends (the requester may have answered while the agent was still working).
 * Returns the task as it is afterwards.
 */
export async function resumeIfAnswered(
  deps: { db: Db; tasks: TaskService },
  taskId: number,
  actorId: string | null,
): Promise<Task | null> {
  const { db } = deps;
  const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
  if (!task || task.status !== 'needs_input') return task ?? null;

  const [open] = await db
    .select({ id: questions.id })
    .from(questions)
    .where(and(eq(questions.taskId, taskId), isNull(questions.answer)))
    .limit(1);
  if (open) return task;

  // The latest round = the questions of the most recent run that asked any.
  const [latest] = await db
    .select({ runId: questions.runId })
    .from(questions)
    .where(eq(questions.taskId, taskId))
    .orderBy(desc(questions.createdAt))
    .limit(1);
  if (!latest) return task;
  const round = await db
    .select({ question: questions.question, answer: questions.answer })
    .from(questions)
    .where(eq(questions.runId, latest.runId))
    .orderBy(asc(questions.createdAt));

  const message = [
    'Here are the answers to your questions.',
    ...round.map((item) => `Q: ${item.question}\nA: ${item.answer}`),
  ].join('\n\n');
  const result = await deps.tasks.applyEvent(taskId, { type: 'answer', message }, actorId);
  return result instanceof Error || result === null ? task : result;
}
