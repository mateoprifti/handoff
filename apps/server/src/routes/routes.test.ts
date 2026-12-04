import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/password';
import { projectMembers, questions, runEvents, runs, tasks, type Project, type User } from '../db/schema';
import { taskChannel } from '../sse/hub';
import { createTestApp, readSse } from '../test/app';
import { createTestDb, insertProject, insertTask, insertUser, type TestDb } from '../test/db';

let t: TestDb;
let h: ReturnType<typeof createTestApp>;
let dev: User;
let member: User; // requester who belongs to `project`
let outsider: User; // requester who belongs to nothing
let project: Project;
let otherProject: Project;
let reposRoot: string;
let worktreesRoot: string;

type Client = Awaited<ReturnType<typeof h.client>>;
let asDev: Client;
let asMember: Client;
let asOutsider: Client;
let anonymous: Client;

beforeAll(async () => {
  t = await createTestDb();
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-routes-')));
  reposRoot = join(base, 'repos');
  worktreesRoot = join(base, 'worktrees');
  mkdirSync(reposRoot);
  h = createTestApp(t.db, { reposRoot, worktreesRoot });
  dev = await insertUser(t.db, { role: 'dev', email: 'dev@example.com', passwordHash: await hashPassword('dev-password') });
  member = await insertUser(t.db, { name: 'Ana' });
  outsider = await insertUser(t.db);
  project = await insertProject(t.db, { slug: 'shop', name: 'Shop' });
  otherProject = await insertProject(t.db, { slug: 'other', name: 'Other' });
  await t.db.insert(projectMembers).values({ projectId: project.id, userId: member.id });
  asDev = await h.client(dev);
  asMember = await h.client(member);
  asOutsider = await h.client(outsider);
  anonymous = await h.client();
});
afterAll(() => t.drop());

const newTask = (extra: Partial<typeof tasks.$inferInsert> = {}) =>
  insertTask(t.db, { projectId: project.id, createdBy: member.id, ...extra });

async function json(res: Response) {
  return (await res.json()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

describe('auth', () => {
  it('login sets an http-only session cookie and returns the user without secrets', async () => {
    const res = await anonymous.post('/auth/login', { email: 'Dev@Example.com', password: 'dev-password' });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ id: dev.id, email: 'dev@example.com', name: dev.name, role: 'dev' });

    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^handoff_session=[\w-]{40,};/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const me = await h.app.request('/me', { headers: { cookie: cookie.split(';')[0]! } });
    expect(await json(me)).toMatchObject({ id: dev.id });
  });

  it('a wrong password and an unknown email get the same answer', async () => {
    const wrong = await anonymous.post('/auth/login', { email: 'dev@example.com', password: 'nope' });
    const unknown = await anonymous.post('/auth/login', { email: 'ghost@example.com', password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await json(wrong)).toEqual(await json(unknown));
    expect(wrong.headers.get('set-cookie')).toBeNull();
  });

  it('a malformed login is a typed 400, not a crash', async () => {
    const res = await anonymous.post('/auth/login', { email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect((await json(res)).error.code).toBe('invalid_input');

    const notJson = await h.app.request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops',
    });
    expect(notJson.status).toBe(400);
  });

  it('after too many wrong passwords for one account, further tries are refused for a while', async () => {
    const victim = await insertUser(t.db, { email: 'locked@example.com', passwordHash: await hashPassword('right-password') });
    const attempt = (password: string) => anonymous.post('/auth/login', { email: 'Locked@example.com', password });
    for (let i = 0; i < 8; i++) expect((await attempt('wrong')).status).toBe(401);

    const blocked = await attempt('right-password');
    expect(blocked.status).toBe(429);
    expect(await json(blocked)).toEqual({
      error: { code: 'rate_limited', message: 'Too many wrong passwords. Wait a few minutes, then try again.' },
    });
    expect(blocked.headers.get('set-cookie')).toBeNull();
    // Other accounts are not affected.
    expect((await anonymous.post('/auth/login', { email: 'dev@example.com', password: 'dev-password' })).status).toBe(200);
    expect(victim.email).toBe('locked@example.com');
  });

  it('a successful login clears earlier wrong tries', async () => {
    await insertUser(t.db, { email: 'forgetful@example.com', passwordHash: await hashPassword('right-password') });
    const attempt = (password: string) => anonymous.post('/auth/login', { email: 'forgetful@example.com', password });
    for (let i = 0; i < 7; i++) await attempt('wrong');
    expect((await attempt('right-password')).status).toBe(200);
    for (let i = 0; i < 7; i++) expect((await attempt('wrong')).status).toBe(401);
    expect((await attempt('right-password')).status).toBe(200);
  });

  it('logout ends that session', async () => {
    const login = await anonymous.post('/auth/login', { email: 'dev@example.com', password: 'dev-password' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    await h.app.request('/auth/logout', { method: 'POST', headers: { cookie, origin: 'http://localhost:5173' } });
    expect((await h.app.request('/me', { headers: { cookie } })).status).toBe(401);
  });

  it.each([
    ['GET', '/me'],
    ['GET', '/projects'],
    ['POST', '/projects'],
    ['GET', '/tasks/1'],
    ['POST', '/tasks/1/start'],
    ['GET', '/stream/task/1'],
  ])('%s %s needs a login', async (method, path) => {
    const res = await h.app.request(path, { method, headers: { origin: 'http://localhost:5173' } });
    expect(res.status).toBe(401);
    expect((await json(res)).error.code).toBe('unauthorized');
  });

  it('refuses a cross-site form post', async () => {
    const res = await h.app.request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
      body: JSON.stringify({ email: 'dev@example.com', password: 'dev-password' }),
    });
    expect(res.status).toBe(403);
    expect((await json(res)).error.code).toBe('forbidden');
  });

  it('refuses a body-less POST from another site even with a valid session', async () => {
    const task = await newTask();
    const login = await anonymous.post('/auth/login', { email: 'dev@example.com', password: 'dev-password' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const res = await h.app.request(`/tasks/${task.id}/start`, {
      method: 'POST',
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect(res.status).toBe(403);
    expect((await json(await asDev.get(`/tasks/${task.id}`))).task.status).toBe('backlog');
  });
});

describe('projects', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd });
  function makeRepo(name: string, files: Record<string, string> = {}) {
    const dir = join(reposRoot, name);
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'README.md'), 'hi\n');
    for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content);
    git(dir, 'add', '.');
    git(dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
    return dir;
  }

  it('a dev adds a project by pointing at a folder; everything else is worked out', async () => {
    const repo = makeRepo('flower-blog', { 'package.json': '{}', 'pnpm-lock.yaml': '' });
    const res = await asDev.post('/projects', { source: repo });
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({
      name: 'Flower blog',
      slug: 'flower-blog',
      repoPath: repo,
      worktreesRoot,
      defaultBranch: 'main',
      defaultAgent: 'claude',
      allowedCommands: ['pnpm'],
    });
  });

  it('what the person typed wins over what was detected', async () => {
    const repo = makeRepo('custom');
    git(repo, 'branch', 'develop');
    const res = await asDev.post('/projects', { source: repo, name: 'My name', slug: 'mine', defaultBranch: 'develop', allowedCommands: ['make'] });
    expect(await json(res)).toMatchObject({ name: 'My name', slug: 'mine', defaultBranch: 'develop', allowedCommands: ['make'] });
  });

  it('two projects with the same name get different short names', async () => {
    const a = await json(await asDev.post('/projects', { source: makeRepo('twins/a'), name: 'Twin' }));
    const b = await json(await asDev.post('/projects', { source: makeRepo('twins/b'), name: 'Twin' }));
    expect([a.slug, b.slug]).toEqual(['twin', 'twin-2']);
  });

  it.each([
    ['/nonexistent/handoff/x', 'source', 'That folder does not exist on the server.'],
    ['not/absolute', 'source', 'Use the full path, starting with /.'],
    ['', 'source', 'Say where the code is: a folder on the server or a Git link.'],
  ])('a bad location %j names the field and says what is wrong', async (source, field, message) => {
    const res = await asDev.post('/projects', { source });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.error.details).toEqual([{ path: field, message }]);
    expect(body.error.message).toBe(message);
  });

  it('says which of several fields are wrong, each with its own reason', async () => {
    const res = await asDev.post('/projects', { source: makeRepo('multi'), slug: 'Bad Slug', defaultBranch: 'nope' });
    const body = await json(res);
    expect(body.error.details).toEqual([{ path: 'slug', message: 'Use lowercase letters, digits and dashes (up to 40).' }]);

    const branch = await json(await asDev.post('/projects', { source: join(reposRoot, 'multi'), defaultBranch: 'nope' }));
    expect(branch.error.details).toEqual([{ path: 'defaultBranch', message: 'There is no branch called "nope" in that repository.' }]);
  });

  it('refuses the same repository twice, and a short name that is taken', async () => {
    const repo = makeRepo('once');
    await asDev.post('/projects', { source: repo, slug: 'once' });
    const again = await asDev.post('/projects', { source: repo });
    expect(again.status).toBe(409);
    expect((await json(again)).error).toMatchObject({ code: 'conflict', message: 'That repository is already a project here, called "Once".' });

    const taken = await asDev.post('/projects', { source: makeRepo('other-one'), slug: 'once' });
    expect(taken.status).toBe(409);
    expect((await json(taken)).error.details).toEqual([{ path: 'slug', message: 'Another project already uses the short name "once".' }]);
  });

  it('a Git link is copied onto the server first', async () => {
    // A link has to be a network address, so the copy itself is covered in inspect.test.ts.
    const res = await asDev.post('/projects', { source: 'https://127.0.0.1:1/acme/unreachable.git' });
    expect(res.status).toBe(400);
    expect((await json(res)).error.details).toEqual([
      { path: 'source', message: 'Could not copy that repository. Check the link, and that this server is allowed to read it.' },
    ]);
    expect(existsSync(join(reposRoot, 'unreachable'))).toBe(false);
  });

  it('a Git link that is already a project is refused before anything is copied', async () => {
    const repo = makeRepo('linked');
    git(repo, 'remote', 'add', 'origin', 'https://127.0.0.1:1/acme/linked.git');
    await asDev.post('/projects', { source: repo, name: 'Linked shop' });

    const res = await asDev.post('/projects', { source: 'https://127.0.0.1:1/acme/linked' });
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toBe('That repository is already a project here, called "Linked shop".');
  });

  it('looks at a location before anything is created', async () => {
    const repo = makeRepo('peek', { 'Cargo.toml': '' });
    expect(await json(await asDev.post('/projects/inspect', { source: repo }))).toEqual({
      kind: 'folder', path: repo, name: 'Peek', defaultBranch: 'main', commands: ['cargo'], setupCommand: '', hasRemote: false,
    });
    expect(await json(await asDev.post('/projects/inspect', { source: 'git@github.com:acme/flower-shop.git' }))).toEqual({
      kind: 'link', name: 'Flower shop',
    });
    const bad = await asDev.post('/projects/inspect', { source: '/nonexistent/x' });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error.message).toBe('That folder does not exist on the server.');
  });

  it('suggests repositories found on the server that are not projects yet', async () => {
    const fresh = makeRepo('suggest-me');
    const body = await json(await asDev.get('/projects/suggestions'));
    expect(body.reposRoot).toBe(reposRoot);
    const paths = body.found.map((r: { path: string }) => r.path);
    expect(paths).toContain(fresh);
    expect(paths).not.toContain(join(reposRoot, 'once'));
  });

  it('a requester cannot create, inspect or change projects', async () => {
    expect((await asMember.post('/projects', { source: '/x' })).status).toBe(403);
    expect((await asMember.post('/projects/inspect', { source: '/x' })).status).toBe(403);
    expect((await asMember.get('/projects/suggestions')).status).toBe(403);
    expect((await asMember.patch(`/projects/${project.id}`, { name: 'Hacked' })).status).toBe(403);
  });

  it('a dev sees every project; a requester only the ones they belong to', async () => {
    const all = (await json(await asDev.get('/projects'))).map((p: Project) => p.slug);
    expect(all).toEqual(expect.arrayContaining(['shop', 'other', 'flower-blog']));
    expect((await json(await asMember.get('/projects'))).map((p: Project) => p.slug)).toEqual(['shop']);
    expect(await json(await asOutsider.get('/projects'))).toEqual([]);
  });

  it('a dev updates settings without touching fields that were not sent', async () => {
    const res = await asDev.patch(`/projects/${otherProject.id}`, { allowedCommands: ['pnpm'] });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ name: 'Other', allowedCommands: ['pnpm'], defaultBranch: 'main' });
  });

  it('changing the repository folder is checked the same way as on creation', async () => {
    const res = await asDev.patch(`/projects/${otherProject.id}`, { repoPath: '/nonexistent/handoff/x' });
    expect(res.status).toBe(400);
    expect((await json(res)).error.details).toEqual([{ path: 'repoPath', message: 'That folder does not exist on the server.' }]);
  });

  it('an unknown or malformed project id is a 404', async () => {
    expect((await asDev.patch('/projects/00000000-0000-4000-8000-000000000000', { name: 'x' })).status).toBe(404);
    expect((await asDev.patch('/projects/not-a-uuid', { name: 'x' })).status).toBe(404);
    expect((await asDev.get('/projects/not-a-uuid/tasks')).status).toBe(404);
  });
});

describe('tasks', () => {
  it('a member creates a task: it lands at the bottom of the backlog under their name', async () => {
    const first = await json(await asMember.post(`/projects/${project.id}/tasks`, { title: ' First ' }));
    const second = await json(await asMember.post(`/projects/${project.id}/tasks`, { title: 'Second' }));
    expect(first).toMatchObject({ title: 'First', status: 'backlog', createdBy: member.id, mode: 'build' });
    expect(second.position).toBeGreaterThan(first.position);
  });

  it('lists a project board in column order', async () => {
    const res = await asMember.get(`/projects/${project.id}/tasks`);
    const list = await json(res);
    const positions = list.filter((x: { status: string }) => x.status === 'backlog').map((x: { position: number }) => x.position);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('someone outside the project cannot see that it or its tasks exist', async () => {
    const task = await newTask();
    expect((await asOutsider.get(`/projects/${project.id}/tasks`)).status).toBe(404);
    expect((await asOutsider.post(`/projects/${project.id}/tasks`, { title: 'x' })).status).toBe(404);
    expect((await asOutsider.get(`/tasks/${task.id}`)).status).toBe(404);
    expect((await asOutsider.post(`/tasks/${task.id}/start`)).status).toBe(404);
    expect((await asOutsider.get(`/stream/task/${task.id}`)).status).toBe(404);
    expect((await asOutsider.get(`/stream/board/${project.id}`)).status).toBe(404);
  });

  it.each(['abc', '0', '-1', '1.5', '99999999999999999999'])('task id %j is a 404, not a crash', async (id) => {
    expect((await asDev.get(`/tasks/${id}`)).status).toBe(404);
  });

  it('task detail carries its comments, questions and history', async () => {
    const task = await newTask();
    await asMember.post(`/tasks/${task.id}/comments`, { body: 'Please hurry' });
    await asMember.post(`/tasks/${task.id}/start`);
    const detail = await json(await asMember.get(`/tasks/${task.id}`));
    expect(detail.task).toMatchObject({ id: task.id, status: 'queued' });
    expect(detail.comments).toMatchObject([{ body: 'Please hurry', author: 'Ana' }]);
    expect(detail.questions).toEqual([]);
    expect(detail.history).toMatchObject([{ event: 'start', fromStatus: 'backlog', toStatus: 'queued', actor: 'Ana' }]);
  });

  it('a member edits the text of a task', async () => {
    const task = await newTask();
    const res = await asMember.patch(`/tasks/${task.id}`, { title: 'Better title', priority: 2 });
    expect(await json(res)).toMatchObject({ title: 'Better title', priority: 2, description: '' });
  });

  it('agent, model and mode are for devs only', async () => {
    const task = await newTask();
    const denied = await asMember.patch(`/tasks/${task.id}`, { title: 'ok', modelOverride: 'opus' });
    expect(denied.status).toBe(403);
    expect((await json(await asMember.get(`/tasks/${task.id}`))).task.title).toBe('A task');

    const allowed = await asDev.patch(`/tasks/${task.id}`, { modelOverride: 'opus', mode: 'plan', agentOverride: 'claude' });
    expect(await json(allowed)).toMatchObject({ modelOverride: 'opus', mode: 'plan', agentOverride: 'claude' });
  });

  it('an empty comment is refused', async () => {
    const task = await newTask();
    expect((await asMember.post(`/tasks/${task.id}/comments`, { body: '   ' })).status).toBe(400);
  });
});

describe('task actions', () => {
  it('start queues the task and enqueues exactly one run', async () => {
    const task = await newTask();
    const before = h.enqueued.length;
    const res = await asMember.post(`/tasks/${task.id}/start`);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: task.id, status: 'queued' });
    expect(h.enqueued.slice(before)).toEqual([{ taskId: task.id, kind: 'start' }]);
  });

  it('an action the task is not ready for is a 409 with a plain-language message', async () => {
    const task = await newTask({ status: 'done' });
    const res = await asMember.post(`/tasks/${task.id}/start`);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({
      error: { code: 'invalid_transition', message: 'Cannot start a task that is done' },
    });
  });

  it.each([
    ['cancel', 'running', 'failed'],
    ['retry', 'failed', 'queued'],
    ['approve', 'review', 'done'],
    ['request-changes', 'review', 'backlog'],
  ] as const)('%s moves a %s task to %s', async (action, from, to) => {
    const task = await newTask({ status: from });
    const res = await asMember.post(`/tasks/${task.id}/${action}`);
    expect(await json(res)).toMatchObject({ status: to });
  });

  it('cancel reaches the runner', async () => {
    const task = await newTask({ status: 'running' });
    await asMember.post(`/tasks/${task.id}/cancel`);
    expect(h.cancelled).toContain(task.id);
  });
});

describe('moving cards', () => {
  it('dragging a backlog card to In progress starts it', async () => {
    const task = await newTask();
    const res = await asMember.post(`/tasks/${task.id}/move`, { column: 'in_progress', index: 0 });
    expect(await json(res)).toMatchObject({ status: 'queued' });
    expect(h.enqueued).toContainEqual({ taskId: task.id, kind: 'start' });
  });

  it('reordering inside a column changes only the position', async () => {
    const p = await insertProject(t.db);
    const mk = (position: number) => insertTask(t.db, { projectId: p.id, createdBy: dev.id, position });
    const [a, b, c] = [await mk(1), await mk(2), await mk(3)];

    const res = await asDev.post(`/tasks/${c.id}/move`, { column: 'backlog', index: 0 });
    expect(await json(res)).toMatchObject({ id: c.id, status: 'backlog' });

    const order = (await json(await asDev.get(`/projects/${p.id}/tasks`))).map((x: { id: number }) => x.id);
    expect(order).toEqual([c.id, a.id, b.id]);
  });

  it('dropping between two cards lands between them; an index past the end means the bottom', async () => {
    const p = await insertProject(t.db);
    const mk = (position: number) => insertTask(t.db, { projectId: p.id, createdBy: dev.id, position });
    const [a, b, c] = [await mk(1), await mk(2), await mk(3)];

    await asDev.post(`/tasks/${c.id}/move`, { column: 'backlog', index: 1 });
    await asDev.post(`/tasks/${a.id}/move`, { column: 'backlog', index: 50 });

    const order = (await json(await asDev.get(`/projects/${p.id}/tasks`))).map((x: { id: number }) => x.id);
    expect(order).toEqual([c.id, b.id, a.id]);
  });

  it('still orders correctly when neighbouring positions leave no gap', async () => {
    const p = await insertProject(t.db);
    const mk = (position: number) => insertTask(t.db, { projectId: p.id, createdBy: dev.id, position });
    const [a, b, c] = [await mk(5), await mk(5), await mk(9)];

    await asDev.post(`/tasks/${c.id}/move`, { column: 'backlog', index: 1 });

    const list = await json(await asDev.get(`/projects/${p.id}/tasks`));
    const ids = list.map((x: { id: number }) => x.id);
    expect(ids.indexOf(c.id)).toBe(1);
    expect(new Set(list.map((x: { position: number }) => x.position)).size).toBe(3);
    expect(ids).toContain(a.id);
    expect(ids).toContain(b.id);
  });

  it('a move only the agent can cause is refused and nothing changes', async () => {
    const task = await newTask();
    const res = await asMember.post(`/tasks/${task.id}/move`, { column: 'done', index: 0 });
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toBe('A task that is not started yet cannot be moved to Done');
    expect((await json(await asMember.get(`/tasks/${task.id}`))).task).toMatchObject({ status: 'backlog', position: task.position });
  });
});

describe('runs (dev view)', () => {
  it('a dev reads runs and their raw events, optionally only those after a sequence number', async () => {
    const task = await newTask();
    const [run] = await t.db
      .insert(runs)
      .values({ taskId: task.id, kind: 'start', agent: 'claude', runToken: `secret-${task.id}`, sessionId: 's1' })
      .returning();
    await t.db.insert(runEvents).values([
      { runId: run!.id, seq: 1, type: 'text', payload: { type: 'text', text: 'one' } },
      { runId: run!.id, seq: 2, type: 'text', payload: { type: 'text', text: 'two' } },
    ]);

    const list = await json(await asDev.get(`/tasks/${task.id}/runs`));
    expect(list).toMatchObject([{ id: run!.id, sessionId: 's1' }]);
    expect(JSON.stringify(list)).not.toContain('secret-');

    expect((await json(await asDev.get(`/runs/${run!.id}/events`))).map((e: { seq: number }) => e.seq)).toEqual([1, 2]);
    expect((await json(await asDev.get(`/runs/${run!.id}/events?after=1`))).map((e: { seq: number }) => e.seq)).toEqual([2]);
    expect((await asDev.get(`/runs/${run!.id}/events?after=abc`)).status).toBe(400);
  });

  it('requesters never get raw logs', async () => {
    const task = await newTask();
    expect((await asMember.get(`/tasks/${task.id}/runs`)).status).toBe(403);
    expect((await asMember.get('/runs/00000000-0000-4000-8000-000000000000/events')).status).toBe(403);
  });

  it('an unknown run is a 404', async () => {
    expect((await asDev.get('/runs/00000000-0000-4000-8000-000000000000/events')).status).toBe(404);
    expect((await asDev.get('/runs/nope/events')).status).toBe(404);
  });
});

describe('live streams', () => {
  it('the board stream tells members about task changes in that project', async () => {
    const task = await newTask();
    const res = await asMember.get(`/stream/board/${project.id}`);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reading = readSse(res, `"id":${task.id}`);
    await asDev.post(`/tasks/${task.id}/start`);
    const text = await reading;
    expect(text).toContain('event: task.updated');
    expect(text).toContain(`"id":${task.id}`);
  });

  it('on the task stream a dev gets raw run events; a requester does not', async () => {
    const task = await newTask();
    const devStream = readSse(await asDev.get(`/stream/task/${task.id}`), 'marker-event');
    const memberStream = readSse(await asMember.get(`/stream/task/${task.id}`), 'marker-event', 300);
    await new Promise((resolve) => setTimeout(resolve, 50));

    h.hub.publish(taskChannel(task.id), { type: 'run.event', data: { runId: 'r', seq: 1, event: { type: 'text', text: 'raw log' } } });
    h.hub.publish(taskChannel(task.id), { type: 'task.updated', data: { marker: 'marker-event' } });

    expect(await devStream).toContain('raw log');
    const forMember = await memberStream;
    expect(forMember).toContain('marker-event');
    expect(forMember).not.toContain('raw log');
  });
});

describe('combined live stream (one connection per browser tab)', () => {
  it('carries both the board and the open task', async () => {
    const task = await newTask();
    const res = await asDev.get(`/stream?projectId=${project.id}&taskId=${task.id}`);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reading = readSse(res, 'from-task');
    await new Promise((resolve) => setTimeout(resolve, 50));
    h.hub.publish(`board:${project.id}`, { type: 'task.updated', data: { marker: 'from-board' } });
    h.hub.publish(taskChannel(task.id), { type: 'progress.created', data: { marker: 'from-task' } });
    const text = await reading;
    expect(text).toContain('from-board');
    expect(text).toContain('from-task');
  });

  it('delivers a task change once, though it is published to both channels', async () => {
    const task = await newTask();
    const reading = readSse(await asDev.get(`/stream?projectId=${project.id}&taskId=${task.id}`), 'never-appears', 400);
    await asDev.post(`/tasks/${task.id}/start`);
    const text = await reading;
    expect(text.match(/event: task\.updated/g)).toHaveLength(1);
  });

  it('keeps raw run events from requesters here too', async () => {
    const task = await newTask();
    const reading = readSse(await asMember.get(`/stream?projectId=${project.id}&taskId=${task.id}`), 'marker-event', 300);
    await new Promise((resolve) => setTimeout(resolve, 50));
    h.hub.publish(taskChannel(task.id), { type: 'run.event', data: { event: { text: 'raw log' } } });
    h.hub.publish(taskChannel(task.id), { type: 'progress.created', data: { marker: 'marker-event' } });
    const text = await reading;
    expect(text).toContain('marker-event');
    expect(text).not.toContain('raw log');
  });

  it('checks access to each part, and needs at least one', async () => {
    const task = await newTask();
    expect((await asOutsider.get(`/stream?projectId=${project.id}`)).status).toBe(404);
    expect((await asOutsider.get(`/stream?taskId=${task.id}`)).status).toBe(404);
    expect((await asMember.get(`/stream?projectId=${otherProject.id}&taskId=${task.id}`)).status).toBe(404);
    expect((await asMember.get('/stream')).status).toBe(400);
    expect((await asMember.get(`/stream?projectId=${project.id}`)).status).toBe(200);
  });
});

describe('questions on the task detail', () => {
  it('are listed oldest first with their answers', async () => {
    const task = await newTask();
    const [run] = await t.db.insert(runs).values({ taskId: task.id, kind: 'start', agent: 'claude', runToken: `q-${task.id}` }).returning();
    await t.db.insert(questions).values({ taskId: task.id, runId: run!.id, question: 'Which colour?', options: ['Blue', 'Red'] });
    const detail = await json(await asMember.get(`/tasks/${task.id}`));
    expect(detail.questions).toMatchObject([{ question: 'Which colour?', options: ['Blue', 'Red'], answer: null }]);
    expect((await t.db.select().from(tasks).where(eq(tasks.id, task.id)))[0]!.status).toBe('backlog');
  });
});
