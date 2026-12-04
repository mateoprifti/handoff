import { answerSchema } from '@handoff/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { questions } from '../db/schema';
import { findTask, isUuid } from '../http/access';
import { fail, notFound, readBody, type AppDeps, type AppEnv } from '../http/context';
import { taskChannel } from '../sse/hub';
import { resumeIfAnswered } from '../tasks/questions';

export function questionRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();

  app.post('/questions/:id/answer', async (c) => {
    const user = c.get('user');
    const id = c.req.param('id');
    if (!isUuid(id)) return notFound(c);
    const [question] = await db.select().from(questions).where(eq(questions.id, id));
    const task = question ? await findTask(db, user, String(question.taskId)) : null;
    if (!question || !task) return notFound(c);

    const body = await readBody(c, answerSchema);
    if ('response' in body) return body.response;

    // Only an unanswered question can be answered: two people answering get one winner.
    const [answered] = await db
      .update(questions)
      .set({ answer: body.data.answer, answeredBy: user.id, answeredAt: new Date() })
      .where(and(eq(questions.id, id), isNull(questions.answer)))
      .returning({
        id: questions.id,
        question: questions.question,
        options: questions.options,
        answer: questions.answer,
        answeredAt: questions.answeredAt,
        createdAt: questions.createdAt,
      });
    if (!answered) return fail(c, 'conflict', 'This question has already been answered');

    deps.hub.publish(taskChannel(task.id), { type: 'question.answered', data: answered });
    const after = await resumeIfAnswered(deps, task.id, user.id);
    return c.json({ question: answered, task: after ?? task });
  });

  return app;
}
