import { and, eq } from 'drizzle-orm';
import { createMiddleware } from 'hono/factory';
import type { Db } from '../db/client';
import { projectMembers, projects, tasks, type Project, type Task, type User } from '../db/schema';
import { fail, type AppEnv } from './context';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

/** Task ids are positive integers that fit a Postgres int. */
export function parseTaskId(value: string): number | null {
  return /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;
}

export const requireDev = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('user').role !== 'dev') return fail(c, 'forbidden', 'Only developers can do this');
  await next();
});

// Devs see every project; requesters only those they are a member of. To anyone else a
// project (and everything in it) does not exist, so callers answer 404, not 403.

async function isMember(db: Db, user: User, projectId: string): Promise<boolean> {
  if (user.role === 'dev') return true;
  const [row] = await db
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)));
  return row !== undefined;
}

export async function findProject(db: Db, user: User, id: string): Promise<Project | null> {
  if (!isUuid(id)) return null;
  const [project] = await db.select().from(projects).where(eq(projects.id, id));
  if (!project || !(await isMember(db, user, project.id))) return null;
  return project;
}

export async function findTask(db: Db, user: User, idParam: string): Promise<Task | null> {
  const id = parseTaskId(idParam);
  if (id === null) return null;
  const [task] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!task || !(await isMember(db, user, task.projectId))) return null;
  return task;
}
