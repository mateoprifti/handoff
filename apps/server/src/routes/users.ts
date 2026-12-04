import { createUserSchema, membersSchema, updateUserSchema } from '@handoff/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { hashPassword } from '../auth/password';
import { projectMembers, projects, users, type User } from '../db/schema';
import { isUuid, requireDev } from '../http/access';
import { fail, notFound, readBody, type AppDeps, type AppEnv } from '../http/context';

// M5: devs manage who can log in and which projects each person sees.
export function userRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();

  const view = (user: User, projectIds: string[]) => ({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    telegramChatId: user.telegramChatId,
    projectIds,
  });

  async function projectIdsOf(userId: string) {
    const rows = await db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.userId, userId));
    return rows.map((row) => row.projectId);
  }

  app.get('/users', requireDev, async (c) => {
    const [all, memberships] = await Promise.all([
      db.select().from(users).orderBy(asc(users.name)),
      db.select().from(projectMembers),
    ]);
    return c.json(
      all.map((user) =>
        view(user, memberships.filter((m) => m.userId === user.id).map((m) => m.projectId)),
      ),
    );
  });

  app.post('/users', requireDev, async (c) => {
    const body = await readBody(c, createUserSchema);
    if ('response' in body) return body.response;
    const { password, ...rest } = body.data;

    const [user] = await db
      .insert(users)
      .values({ ...rest, passwordHash: await hashPassword(password) })
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (!user) return fail(c, 'conflict', 'Someone with that email already has an account');
    return c.json(view(user, []), 201);
  });

  app.patch('/users/:id', requireDev, async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return notFound(c);
    const body = await readBody(c, updateUserSchema);
    if ('response' in body) return body.response;
    const { password, ...rest } = body.data;

    if (rest.email) {
      const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, rest.email));
      if (taken && taken.id !== id) return fail(c, 'conflict', 'Someone with that email already has an account');
    }
    const [user] = await db
      .update(users)
      .set({ ...rest, ...(password ? { passwordHash: await hashPassword(password) } : {}) })
      .where(eq(users.id, id))
      .returning();
    return user ? c.json(view(user, await projectIdsOf(user.id))) : notFound(c);
  });

  app.get('/projects/:id/members', requireDev, async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return notFound(c);
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!project) return notFound(c);
    const rows = await db.select().from(projectMembers).where(eq(projectMembers.projectId, id));
    return c.json({ userIds: rows.map((row) => row.userId) });
  });

  app.put('/projects/:id/members', requireDev, async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return notFound(c);
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!project) return notFound(c);
    const body = await readBody(c, membersSchema);
    if ('response' in body) return body.response;
    const userIds = [...new Set(body.data.userIds)];

    if (userIds.length) {
      const known = await db.select({ id: users.id }).from(users).where(inArray(users.id, userIds));
      if (known.length !== userIds.length) return fail(c, 'invalid_input', 'One of those people does not exist');
    }
    await db.transaction(async (tx) => {
      await tx.delete(projectMembers).where(eq(projectMembers.projectId, id));
      if (userIds.length) {
        await tx.insert(projectMembers).values(userIds.map((userId) => ({ projectId: id, userId })));
      }
    });
    return c.json({ userIds });
  });

  return app;
}
