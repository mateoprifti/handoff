import { and, asc, eq, getTableColumns, gt } from 'drizzle-orm';
import { Hono } from 'hono';
import { runEvents, runs } from '../db/schema';
import { findTask, isUuid, requireDev } from '../http/access';
import { fail, notFound, type AppDeps, type AppEnv } from '../http/context';

// Dev view (SPEC §7): raw runs and events. Requesters never see these.
export function runRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();

  // The run token authenticates the agent's MCP connection; it never leaves the server.
  const { runToken: _runToken, ...runColumns } = getTableColumns(runs);

  app.get('/tasks/:id/runs', requireDev, async (c) => {
    const task = await findTask(db, c.get('user'), c.req.param('id'));
    if (!task) return notFound(c);
    return c.json(
      await db.select(runColumns).from(runs).where(eq(runs.taskId, task.id)).orderBy(asc(runs.startedAt)),
    );
  });

  app.get('/runs/:id/events', requireDev, async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return notFound(c);

    const afterParam = c.req.query('after');
    if (afterParam !== undefined && !/^\d{1,9}$/.test(afterParam)) {
      return fail(c, 'invalid_input', '"after" must be a sequence number');
    }
    const [run] = await db.select({ id: runs.id }).from(runs).where(eq(runs.id, id));
    if (!run) return notFound(c);

    return c.json(
      await db
        .select({ seq: runEvents.seq, type: runEvents.type, payload: runEvents.payload, createdAt: runEvents.createdAt })
        .from(runEvents)
        .where(and(eq(runEvents.runId, id), gt(runEvents.seq, Number(afterParam ?? 0))))
        .orderBy(asc(runEvents.seq)),
    );
  });

  return app;
}
