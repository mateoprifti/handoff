import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyPassword } from '../auth/password';
import { progressUpdates, projectMembers, questions, runs, taskEvents, tasks, users, type Project, type User } from '../db/schema';
import { createTestApp } from '../test/app';
import { createTestDb, insertProject, insertTask, insertUser, type TestDb } from '../test/db';

let t: TestDb;
let h: ReturnType<typeof createTestApp>;
let dev: User;
let member: User;
let outsider: User;
let project: Project;
let attachmentsDir: string;

type Client = Awaited<ReturnType<typeof h.client>>;
let asDev: Client;
let asMember: Client;
let asOutsider: Client;

beforeAll(async () => {
  t = await createTestDb();
  attachmentsDir = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-att-')));
  h = createTestApp(t.db, { attachmentsDir });
  dev = await insertUser(t.db, { role: 'dev', name: 'Teo' });
  member = await insertUser(t.db, { name: 'Ana' });
  outsider = await insertUser(t.db);
  project = await insertProject(t.db, { slug: 'shop' });
  await t.db.insert(projectMembers).values({ projectId: project.id, userId: member.id });
  asDev = await h.client(dev);
  asMember = await h.client(member);
  asOutsider = await h.client(outsider);
});
afterAll(() => t.drop());

const newTask = (extra: Partial<typeof tasks.$inferInsert> = {}) =>
  insertTask(t.db, { projectId: project.id, createdBy: member.id, ...extra });

async function newRun(taskId: number, extra: Partial<typeof runs.$inferInsert> = {}) {
  const [run] = await t.db
    .insert(runs)
    .values({ taskId, kind: 'start', agent: 'claude', runToken: `tok-${taskId}-${Math.random()}`, status: 'finished', ...extra })
    .returning();
  return run!;
}

async function ask(taskId: number, runId: string, question: string) {
  const [row] = await t.db.insert(questions).values({ taskId, runId, question }).returning();
  return row!;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response) => (await res.json()) as any;
const status = async (taskId: number) => (await t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!.status;

describe('answering questions', () => {
  it('answering the only open question resumes the agent with the question and the answer', async () => {
    const task = await newTask({ status: 'needs_input' });
    const run = await newRun(task.id, { asked: true, sessionId: 's1' });
    const q = await ask(task.id, run.id, 'Which colour?');
    const before = h.enqueued.length;

    const res = await asMember.post(`/questions/${q.id}/answer`, { answer: ' Blue ' });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ question: { id: q.id, answer: 'Blue' }, task: { status: 'queued' } });

    expect(h.enqueued.slice(before)).toEqual([
      { taskId: task.id, kind: 'resume', message: 'Here are the answers to your questions.\n\nQ: Which colour?\nA: Blue' },
    ]);
    const [stored] = await t.db.select().from(questions).where(eq(questions.id, q.id));
    expect(stored).toMatchObject({ answer: 'Blue', answeredBy: member.id });
    expect(stored!.answeredAt).toBeInstanceOf(Date);
  });

  it('with several questions the agent resumes only after the last one, with all of them', async () => {
    const task = await newTask({ status: 'needs_input' });
    const run = await newRun(task.id, { asked: true, sessionId: 's1' });
    const q1 = await ask(task.id, run.id, 'Colour?');
    const q2 = await ask(task.id, run.id, 'Font?');
    const before = h.enqueued.length;

    expect(await json(await asMember.post(`/questions/${q1.id}/answer`, { answer: 'Blue' }))).toMatchObject({ task: { status: 'needs_input' } });
    expect(h.enqueued.length).toBe(before);

    await asMember.post(`/questions/${q2.id}/answer`, { answer: 'Serif' });
    expect(h.enqueued.slice(before)).toEqual([
      { taskId: task.id, kind: 'resume', message: 'Here are the answers to your questions.\n\nQ: Colour?\nA: Blue\n\nQ: Font?\nA: Serif' },
    ]);
  });

  it('does not repeat questions from earlier rounds', async () => {
    const task = await newTask({ status: 'needs_input' });
    const first = await newRun(task.id, { asked: true, sessionId: 's1' });
    await t.db.insert(questions).values({ taskId: task.id, runId: first.id, question: 'Old?', answer: 'Yes', answeredBy: member.id, answeredAt: new Date() });
    const second = await newRun(task.id, { asked: true, sessionId: 's1', kind: 'resume' });
    const q = await ask(task.id, second.id, 'New?');
    const before = h.enqueued.length;
    await asMember.post(`/questions/${q.id}/answer`, { answer: 'No' });
    expect(h.enqueued[before]!.message).toBe('Here are the answers to your questions.\n\nQ: New?\nA: No');
  });

  it('an answer given while the agent is still running is kept; nothing is queued yet', async () => {
    const task = await newTask({ status: 'running' });
    const run = await newRun(task.id, { asked: true, status: 'running' });
    const q = await ask(task.id, run.id, 'Colour?');
    const before = h.enqueued.length;
    const res = await asMember.post(`/questions/${q.id}/answer`, { answer: 'Blue' });
    expect(res.status).toBe(200);
    expect(await status(task.id)).toBe('running');
    expect(h.enqueued.length).toBe(before);
  });

  it('a question can be answered once', async () => {
    const task = await newTask({ status: 'needs_input' });
    const run = await newRun(task.id, { asked: true, sessionId: 's1' });
    const q = await ask(task.id, run.id, 'Colour?');
    await asMember.post(`/questions/${q.id}/answer`, { answer: 'Blue' });
    const again = await asMember.post(`/questions/${q.id}/answer`, { answer: 'Red' });
    expect(again.status).toBe(409);
    expect((await t.db.select().from(questions).where(eq(questions.id, q.id)))[0]!.answer).toBe('Blue');
  });

  it('rejects an empty answer, an unknown question, and people outside the project', async () => {
    const task = await newTask({ status: 'needs_input' });
    const run = await newRun(task.id, { asked: true });
    const q = await ask(task.id, run.id, 'Colour?');
    expect((await asMember.post(`/questions/${q.id}/answer`, { answer: '  ' })).status).toBe(400);
    expect((await asMember.post('/questions/00000000-0000-4000-8000-000000000000/answer', { answer: 'x' })).status).toBe(404);
    expect((await asMember.post('/questions/nope/answer', { answer: 'x' })).status).toBe(404);
    expect((await asOutsider.post(`/questions/${q.id}/answer`, { answer: 'x' })).status).toBe(404);
  });
});

describe('request changes', () => {
  it('with a note: the note becomes a comment and the agent continues with it', async () => {
    const task = await newTask({ status: 'review' });
    await newRun(task.id, { sessionId: 's1' });
    const before = h.enqueued.length;
    const res = await asMember.post(`/tasks/${task.id}/request-changes`, { message: 'Make the button blue' });
    expect(await json(res)).toMatchObject({ status: 'queued' });
    expect(h.enqueued.slice(before)).toEqual([{ taskId: task.id, kind: 'resume', message: 'Make the button blue' }]);
    const detail = await json(await asMember.get(`/tasks/${task.id}`));
    expect(detail.comments).toMatchObject([{ body: 'Make the button blue', author: 'Ana' }]);
  });

  it('without a note: parks the task in the backlog and adds no comment', async () => {
    const task = await newTask({ status: 'review' });
    expect(await json(await asMember.post(`/tasks/${task.id}/request-changes`))).toMatchObject({ status: 'backlog' });
    expect(await json(await asMember.post(`/tasks/${(await newTask({ status: 'review' })).id}/request-changes`, {}))).toMatchObject({ status: 'backlog' });
    expect((await json(await asMember.get(`/tasks/${task.id}`))).comments).toEqual([]);
  });

  it('a refused request leaves no stray comment behind', async () => {
    const task = await newTask({ status: 'backlog' });
    const res = await asMember.post(`/tasks/${task.id}/request-changes`, { message: 'x' });
    expect(res.status).toBe(409);
    expect((await json(await asMember.get(`/tasks/${task.id}`))).comments).toEqual([]);
  });
});

describe('task detail for the requester', () => {
  it('shows progress lines, the agent summary, and why a task failed', async () => {
    const task = await newTask({ status: 'failed' });
    const run = await newRun(task.id, { summary: 'I fixed the button.' });
    await t.db.insert(progressUpdates).values([
      { taskId: task.id, runId: run.id, summary: 'Looking at the page' },
      { taskId: task.id, runId: run.id, summary: 'Fixed it' },
    ]);
    await t.db.insert(taskEvents).values({ taskId: task.id, event: 'error', fromStatus: 'running', toStatus: 'failed', detail: { reason: 'Not logged in' } });

    const detail = await json(await asMember.get(`/tasks/${task.id}`));
    expect(detail.progress.map((p: { summary: string }) => p.summary)).toEqual(['Looking at the page', 'Fixed it']);
    expect(detail.summary).toBe('I fixed the button.');
    expect(detail.failure).toBe('Not logged in');
    expect(detail.dev).toBeUndefined();
  });

  it('shows notes from the last delivery', async () => {
    const task = await newTask({ status: 'review' });
    await t.db.insert(taskEvents).values({ taskId: task.id, event: 'finished', fromStatus: 'running', toStatus: 'review', detail: { notes: ['The agent did not change any files.'] } });
    expect((await json(await asMember.get(`/tasks/${task.id}`))).notes).toEqual(['The agent did not change any files.']);
  });

  it('gives devs the worktree location for the "continue in a terminal" command', async () => {
    const task = await newTask();
    const detail = await json(await asDev.get(`/tasks/${task.id}`));
    expect(detail.dev).toEqual({ worktreePath: join(project.worktreesRoot, 'shop', String(task.id)) });
  });
});

describe('diff (dev view)', () => {
  it('returns the changes on the task branch against the default branch', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-diff-')));
    const repo = join(base, 'repo');
    mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'T');
    git(repo, 'config', 'user.email', 't@example.com');
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');

    const p = await insertProject(t.db, { slug: 'diffy', repoPath: repo, worktreesRoot: join(base, 'wt') });
    const task = await insertTask(t.db, { projectId: p.id, createdBy: dev.id });
    const wt = join(base, 'wt', 'diffy', String(task.id));
    git(repo, 'worktree', 'add', '-q', wt, '-b', `handoff/${task.id}-x`, 'main');
    writeFileSync(join(wt, 'a.txt'), 'two\n');
    git(wt, 'commit', '-q', '-am', 'change');
    writeFileSync(join(wt, 'b.txt'), 'uncommitted\n');

    const body = await json(await asDev.get(`/tasks/${task.id}/diff`));
    expect(body.diff).toContain('-one');
    expect(body.diff).toContain('+two');
    expect(body.diff).toContain('b.txt');
    expect(body.truncated).toBe(false);
  });

  it('is empty before the agent has started, and off limits to requesters', async () => {
    const task = await newTask();
    expect(await json(await asDev.get(`/tasks/${task.id}/diff`))).toEqual({ diff: '', truncated: false });
    expect((await asMember.get(`/tasks/${task.id}/diff`)).status).toBe(403);
  });
});

describe('attachments', () => {
  function upload(client: 'member' | 'outsider', taskId: number, file: File) {
    const form = new FormData();
    form.set('file', file);
    return h.upload(client === 'member' ? member : outsider, `/tasks/${taskId}/attachments`, form);
  }

  it('a member attaches a screenshot; it is stored under the task and listed on it', async () => {
    const task = await newTask();
    const res = await upload('member', task.id, new File([new Uint8Array([137, 80, 78, 71])], 'Screen Shot.png', { type: 'image/png' }));
    expect(res.status).toBe(201);
    const created = await json(res);
    expect(created).toMatchObject({ name: 'Screen Shot.png', mime: 'image/png', size: 4, url: `/attachments/${created.id}` });

    expect(readdirSync(join(attachmentsDir, String(task.id)))).toHaveLength(1);
    const detail = await json(await asMember.get(`/tasks/${task.id}`));
    expect(detail.attachments).toMatchObject([{ id: created.id, name: 'Screen Shot.png' }]);
    expect(JSON.stringify(detail.attachments)).not.toContain(attachmentsDir);
  });

  it('serves an image back inline to people in the project only', async () => {
    const task = await newTask();
    const { id } = await json(await upload('member', task.id, new File(['img'], 'a.png', { type: 'image/png' })));
    const res = await asMember.get(`/attachments/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toBe('img');
    expect((await asOutsider.get(`/attachments/${id}`)).status).toBe(404);
  });

  it('never serves an uploaded page or script as something the browser would run', async () => {
    const task = await newTask();
    for (const [name, type] of [['evil.html', 'text/html'], ['evil.svg', 'image/svg+xml']] as const) {
      const { id } = await json(await upload('member', task.id, new File(['<script>alert(1)</script>'], name, { type })));
      const res = await asMember.get(`/attachments/${id}`);
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
    }
  });

  it('a file name cannot escape the attachments folder', async () => {
    const task = await newTask();
    const res = await upload('member', task.id, new File(['x'], '../../../etc/passwd', { type: 'text/plain' }));
    expect(res.status).toBe(201);
    const stored = readdirSync(join(attachmentsDir, String(task.id)));
    expect(stored.every((f) => /^[0-9a-f-]{36}(\.[a-z0-9]{1,10})?$/.test(f))).toBe(true);
    expect(existsSync(join(attachmentsDir, '..', 'etc'))).toBe(false);
  });

  it('refuses a request with no file, an empty file, and one over 10 MB', async () => {
    const task = await newTask();
    expect((await h.upload(member, `/tasks/${task.id}/attachments`, new FormData())).status).toBe(400);
    expect((await upload('member', task.id, new File([], 'empty.txt'))).status).toBe(400);
    const big = await upload('member', task.id, new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.bin'));
    expect(big.status).toBe(400);
    expect((await json(big)).error.message).toMatch(/10 MB/);
  });

  it('people outside the project cannot attach', async () => {
    const task = await newTask();
    expect((await upload('outsider', task.id, new File(['x'], 'a.txt'))).status).toBe(404);
  });

  it('deleting removes the file and the listing', async () => {
    const task = await newTask();
    const { id } = await json(await upload('member', task.id, new File(['x'], 'a.txt', { type: 'text/plain' })));
    expect((await asMember.delete(`/attachments/${id}`)).status).toBe(200);
    expect(readdirSync(join(attachmentsDir, String(task.id)))).toEqual([]);
    expect((await asMember.get(`/attachments/${id}`)).status).toBe(404);
  });
});

describe('users and members (dev only)', () => {
  it('a dev creates a user who can then log in; the password is stored hashed', async () => {
    const res = await asDev.post('/users', { email: 'New@Example.com', name: 'New Person', password: 'a-long-password' });
    expect(res.status).toBe(201);
    const created = await json(res);
    expect(created).toEqual({ id: created.id, email: 'new@example.com', name: 'New Person', role: 'requester', telegramChatId: null, projectIds: [] });
    const [row] = await t.db.select().from(users).where(eq(users.id, created.id));
    expect(await verifyPassword('a-long-password', row!.passwordHash)).toBe(true);
    expect((await (await h.client()).post('/auth/login', { email: 'new@example.com', password: 'a-long-password' })).status).toBe(200);
  });

  it('refuses a duplicate email and a short password', async () => {
    expect((await asDev.post('/users', { email: member.email, name: 'x', password: 'a-long-password' })).status).toBe(409);
    expect((await asDev.post('/users', { email: 'short@example.com', name: 'x', password: 'short' })).status).toBe(400);
  });

  it('lists users with the projects they belong to, never password hashes', async () => {
    const list = await json(await asDev.get('/users'));
    expect(list.find((u: { id: string }) => u.id === member.id)).toMatchObject({ name: 'Ana', projectIds: [project.id] });
    expect(JSON.stringify(list)).not.toMatch(/passwordHash|not-a-real-hash|scrypt/);
  });

  it('updates a user: role, Telegram chat, and a password reset', async () => {
    const target = await insertUser(t.db);
    const res = await asDev.patch(`/users/${target.id}`, { role: 'dev', telegramChatId: '12345', password: 'another-long-one' });
    expect(await json(res)).toMatchObject({ role: 'dev', telegramChatId: '12345' });
    const [row] = await t.db.select().from(users).where(eq(users.id, target.id));
    expect(await verifyPassword('another-long-one', row!.passwordHash)).toBe(true);
    expect((await asDev.patch(`/users/${target.id}`, { telegramChatId: 'abc' })).status).toBe(400);
    expect((await asDev.patch('/users/00000000-0000-4000-8000-000000000000', { name: 'x' })).status).toBe(404);
  });

  it('sets the members of a project, replacing the old list', async () => {
    const p = await insertProject(t.db);
    const a = await insertUser(t.db);
    const b = await insertUser(t.db);
    expect(await json(await asDev.put(`/projects/${p.id}/members`, { userIds: [a.id, b.id] }))).toEqual({ userIds: expect.arrayContaining([a.id, b.id]) });
    expect(await json(await asDev.put(`/projects/${p.id}/members`, { userIds: [b.id] }))).toEqual({ userIds: [b.id] });
    expect(await json(await asDev.get(`/projects/${p.id}/members`))).toEqual({ userIds: [b.id] });
    expect((await asDev.put(`/projects/${p.id}/members`, { userIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400);
  });

  it('requesters can do none of this', async () => {
    expect((await asMember.get('/users')).status).toBe(403);
    expect((await asMember.post('/users', { email: 'x@example.com', name: 'x', password: 'a-long-password' })).status).toBe(403);
    expect((await asMember.patch(`/users/${member.id}`, { role: 'dev' })).status).toBe(403);
    expect((await asMember.put(`/projects/${project.id}/members`, { userIds: [] })).status).toBe(403);
    expect((await asMember.get(`/projects/${project.id}/members`)).status).toBe(403);
  });
});
