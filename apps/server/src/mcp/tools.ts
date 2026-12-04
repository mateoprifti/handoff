import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client';
import { attachments, comments, progressUpdates, questions, runs, tasks, users, type Run } from '../db/schema';
import { taskChannel, type Hub } from '../sse/hub';
import type { TaskService } from '../tasks/service';

// SPEC §4.3: the tools an agent run can call. Each is scoped to the run its token belongs to.

export interface ToolDeps {
  db: Db;
  hub: Hub;
  tasks: TaskService;
}

export const ASK_USER_REPLY =
  'Question sent to the user. Stop working now and end your turn; you will be resumed with their answer.';

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  input: z.ZodType;
  handler(deps: ToolDeps, run: Run, input: never): Promise<string>;
}

function tool<S extends z.ZodType>(definition: {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  input: S;
  handler(deps: ToolDeps, run: Run, input: z.infer<S>): Promise<string>;
}): Tool {
  return definition as Tool;
}

export const TOOLS: Tool[] = [
  tool({
    name: 'ask_user',
    description:
      'Ask the person who requested this task a question when a requirement is ambiguous. They are not technical: ask in plain language, one question at a time. After calling this, stop working and end your turn.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question, in plain language.' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional short answers to offer as buttons (2 to 6).',
        },
      },
      required: ['question'],
    },
    input: z.object({
      question: z.string().trim().min(1).max(5000),
      options: z.array(z.string().trim().min(1).max(200)).max(6).optional(),
    }),
    // Non-blocking on purpose (SPEC §4.3): the runner sees `asked` when the run ends and
    // moves the task to needs_input; the answer arrives as the resume prompt.
    async handler({ db, hub }, run, input) {
      const [question] = await db
        .insert(questions)
        .values({
          taskId: run.taskId,
          runId: run.id,
          question: input.question,
          options: input.options?.length ? input.options : null,
        })
        .returning();
      await db.update(runs).set({ asked: true }).where(eq(runs.id, run.id));
      hub.publish(taskChannel(run.taskId), {
        type: 'question.created',
        data: {
          id: question!.id,
          question: question!.question,
          options: question!.options,
          answer: null,
          answeredAt: null,
          createdAt: question!.createdAt,
        },
      });
      return ASK_USER_REPLY;
    },
  }),

  tool({
    name: 'report_progress',
    description:
      'Report a milestone in one plain-language sentence. This is the only thing the requester sees while you work, so say what was achieved, not which files or commands were involved.',
    inputSchema: {
      type: 'object',
      properties: { summary: { type: 'string', description: 'One plain-language sentence.' } },
      required: ['summary'],
    },
    input: z.object({ summary: z.string().trim().min(1).max(500) }),
    async handler({ db, hub, tasks: service }, run, input) {
      const [update] = await db
        .insert(progressUpdates)
        .values({ taskId: run.taskId, runId: run.id, summary: input.summary })
        .returning();
      const [task] = await db
        .update(tasks)
        .set({ latestProgress: input.summary })
        .where(eq(tasks.id, run.taskId))
        .returning();
      hub.publish(taskChannel(run.taskId), {
        type: 'progress.created',
        data: { id: update!.id, summary: update!.summary, createdAt: update!.createdAt },
      });
      if (task) service.announce(task);
      return 'Progress noted.';
    },
  }),

  tool({
    name: 'get_task',
    description:
      'Get the current task: title, description, acceptance criteria, attachments, the questions asked so far with their answers, and comments.',
    inputSchema: { type: 'object', properties: {} },
    input: z.object({}),
    async handler({ db }, run) {
      const [task] = await db.select().from(tasks).where(eq(tasks.id, run.taskId));
      if (!task) throw new Error('The task no longer exists.');
      const [files, qa, notes] = await Promise.all([
        db
          .select({ name: attachments.name, path: attachments.path, mime: attachments.mime })
          .from(attachments)
          .where(eq(attachments.taskId, task.id))
          .orderBy(asc(attachments.createdAt)),
        db
          .select({ question: questions.question, answer: questions.answer })
          .from(questions)
          .where(eq(questions.taskId, task.id))
          .orderBy(asc(questions.createdAt)),
        db
          .select({ author: users.name, body: comments.body })
          .from(comments)
          .innerJoin(users, eq(users.id, comments.userId))
          .where(eq(comments.taskId, task.id))
          .orderBy(asc(comments.createdAt)),
      ]);
      return JSON.stringify(
        {
          title: task.title,
          description: task.description,
          acceptanceCriteria: task.acceptanceCriteria,
          attachments: files,
          questions: qa,
          comments: notes,
        },
        null,
        2,
      );
    },
  }),
];
