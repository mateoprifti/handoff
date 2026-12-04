import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  createProjectSchema,
  createTaskSchema,
  inspectProjectSchema,
  updateProjectSchema,
} from '@handoff/shared';
import { and, asc, eq, inArray, max } from 'drizzle-orm';
import { Hono } from 'hono';
import { projectMembers, projects, tasks } from '../db/schema';
import { findProject, isUuid, requireDev } from '../http/access';
import { fail, invalid, notFound, readBody, type AppDeps, type AppEnv } from '../http/context';
import {
  cloneRepo,
  discoverRepos,
  inspectRepo,
  isGitLink,
  nameFromLink,
  originOf,
  sameRepoLink,
  slugFrom,
} from '../projects/inspect';

const run = promisify(execFile);

const branchExists = (repo: string, branch: string) =>
  run('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  );

export function projectRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();

  app.get('/projects', async (c) => {
    const user = c.get('user');
    if (user.role === 'dev') {
      return c.json(await db.select().from(projects).orderBy(asc(projects.name)));
    }
    const memberOf = db
      .select({ id: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.userId, user.id));
    return c.json(
      await db.select().from(projects).where(inArray(projects.id, memberOf)).orderBy(asc(projects.name)),
    );
  });

  // Repositories already on the server that could become projects with one click.
  app.get('/projects/suggestions', requireDev, async (c) => {
    const existing = await db.select({ repoPath: projects.repoPath }).from(projects);
    return c.json({
      reposRoot: deps.reposRoot,
      found: await discoverRepos(deps.reposRoot, existing.map((p) => p.repoPath)),
    });
  });

  // What Handoff would make of a location, before anything is created.
  app.post('/projects/inspect', requireDev, async (c) => {
    const body = await readBody(c, inspectProjectSchema);
    if ('response' in body) return body.response;
    const { source } = body.data;
    if (isGitLink(source)) return c.json({ kind: 'link', name: nameFromLink(source) });

    const info = await inspectRepo(source);
    if (!info.ok) return invalid(c, [{ path: 'source', message: info.problem }]);
    const { ok: _ok, ...repo } = info;
    return c.json({ kind: 'folder', ...repo });
  });

  app.post('/projects', requireDev, async (c) => {
    const body = await readBody(c, createProjectSchema);
    if ('response' in body) return body.response;
    const { source, ...input } = body.data;

    const existing = await db.select({ slug: projects.slug, name: projects.name, repoPath: projects.repoPath }).from(projects);
    const taken = existing.map((p) => p.slug);
    if (input.slug && taken.includes(input.slug)) {
      return invalid(c, [{ path: 'slug', message: `Another project already uses the short name "${input.slug}".` }], 'conflict');
    }

    // A Git link is copied onto the server first; from there on it is a folder like any other.
    let folder = source;
    let linkName: string | undefined;
    if (isGitLink(source)) {
      // Already here? Say so instead of quietly making a second copy.
      for (const project of existing) {
        if (sameRepoLink(await originOf(project.repoPath), source)) {
          return fail(c, 'conflict', `That repository is already a project here, called "${project.name}".`);
        }
      }
      linkName = input.name ?? nameFromLink(source);
      try {
        folder = await cloneRepo(source, deps.reposRoot, input.slug ?? slugFrom(linkName, taken));
      } catch (error) {
        return invalid(c, [{ path: 'source', message: (error as Error).message }]);
      }
    }

    const repo = await inspectRepo(folder);
    if (!repo.ok) return invalid(c, [{ path: 'source', message: repo.problem }]);

    const duplicate = existing.find((p) => p.repoPath === repo.path);
    if (duplicate) return fail(c, 'conflict', `That repository is already a project here, called "${duplicate.name}".`);

    if (input.defaultBranch && !(await branchExists(repo.path, input.defaultBranch))) {
      return invalid(c, [
        { path: 'defaultBranch', message: `There is no branch called "${input.defaultBranch}" in that repository.` },
      ]);
    }

    const name = input.name ?? linkName ?? repo.name;
    const [project] = await db
      .insert(projects)
      .values({
        ...input,
        name,
        slug: input.slug ?? slugFrom(name, taken),
        repoPath: repo.path,
        worktreesRoot: input.worktreesRoot ?? deps.worktreesRoot,
        defaultBranch: input.defaultBranch ?? repo.defaultBranch,
        allowedCommands: input.allowedCommands ?? repo.commands,
        setupCommand: input.setupCommand ?? repo.setupCommand,
      })
      .onConflictDoNothing({ target: projects.slug })
      .returning();
    if (!project) return fail(c, 'conflict', 'Another project was created with that short name just now. Try again.');
    return c.json(project, 201);
  });

  app.patch('/projects/:id', requireDev, async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) return notFound(c);
    const body = await readBody(c, updateProjectSchema);
    if ('response' in body) return body.response;
    const [current] = await db.select().from(projects).where(eq(projects.id, id));
    if (!current) return notFound(c);

    // The same checks as on creation, for the fields that point at the repository.
    const changes = { ...body.data };
    if (changes.repoPath !== undefined) {
      const repo = await inspectRepo(changes.repoPath);
      if (!repo.ok) return invalid(c, [{ path: 'repoPath', message: repo.problem }]);
      changes.repoPath = repo.path;
    }
    if (changes.defaultBranch !== undefined || changes.repoPath !== undefined) {
      const repoPath = changes.repoPath ?? current.repoPath;
      const branch = changes.defaultBranch ?? current.defaultBranch;
      if ((await inspectRepo(repoPath)).ok && !(await branchExists(repoPath, branch))) {
        return invalid(c, [{ path: 'defaultBranch', message: `There is no branch called "${branch}" in that repository.` }]);
      }
    }

    const [project] = await db.update(projects).set(changes).where(eq(projects.id, id)).returning();
    return project ? c.json(project) : notFound(c);
  });

  app.get('/projects/:id/tasks', async (c) => {
    const project = await findProject(db, c.get('user'), c.req.param('id'));
    if (!project) return notFound(c);
    return c.json(
      await db
        .select()
        .from(tasks)
        .where(eq(tasks.projectId, project.id))
        .orderBy(asc(tasks.position), asc(tasks.id)),
    );
  });

  app.post('/projects/:id/tasks', async (c) => {
    const user = c.get('user');
    const project = await findProject(db, user, c.req.param('id'));
    if (!project) return notFound(c);
    const body = await readBody(c, createTaskSchema);
    if ('response' in body) return body.response;

    // New tasks go to the bottom of the backlog.
    const [bottom] = await db
      .select({ position: max(tasks.position) })
      .from(tasks)
      .where(and(eq(tasks.projectId, project.id), eq(tasks.status, 'backlog')));
    const [task] = await db
      .insert(tasks)
      .values({
        ...body.data,
        projectId: project.id,
        createdBy: user.id,
        position: bottom?.position == null ? 0 : bottom.position + 1,
      })
      .returning();
    deps.tasks.announce(task!);
    return c.json(task, 201);
  });

  return app;
}
