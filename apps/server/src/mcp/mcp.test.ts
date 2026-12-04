import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { comments, progressUpdates, questions, runs, tasks, type Project, type Run, type Task, type User } from '../db/schema';
import { createHub, taskChannel, type HubEvent } from '../sse/hub';
import { createTaskService } from '../tasks/service';
import { createTestDb, insertProject, insertTask, insertUser, type TestDb } from '../test/db';
import { mcpRoutes } from './server';

let t: TestDb;
let user: User;
let project: Project;
let task: Task;
let run: Run;
let app: ReturnType<typeof mcpRoutes>;
let published: HubEvent[];
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  user = await insertUser(t.db, { name: 'Ana' });
  project = await insertProject(t.db);
});
afterAll(() => t.drop());

beforeEach(async () => {
  n += 1;
  task = await insertTask(t.db, {
    projectId: project.id,
    createdBy: user.id,
    status: 'running',
    title: 'Fix login',
    description: 'Dead on mobile.',
    acceptanceCriteria: 'Tap logs in.',
  });
  [run] = (await t.db
    .insert(runs)
    .values({ taskId: task.id, kind: 'start', agent: 'claude', runToken: `token-${n}-${'x'.repeat(30)}` })
    .returning()) as [Run];

  published = [];
  const hub = createHub();
  hub.subscribe(taskChannel(task.id), (e) => published.push(e));
  const service = createTaskService({ db: t.db, hub, effects: { enqueueRun: async () => {}, cancelRun: () => {} } });
  app = mcpRoutes({ db: t.db, hub, tasks: service });
});

async function rpc(method: string, params?: unknown, opts: { token?: string; id?: number | null; headers?: Record<string, string> } = {}) {
  const res = await app.request(`/mcp/${opts.token ?? run.runToken}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...opts.headers },
    body: JSON.stringify({ jsonrpc: '2.0', ...(opts.id === null ? {} : { id: opts.id ?? 1 }), method, params }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const call = (name: string, args: unknown = {}) => rpc('tools/call', { name, arguments: args });
const textOf = (body: { result: { content: { text: string }[] } }) => body.result.content[0]!.text;

describe('MCP protocol', () => {
  it('initialize echoes the client protocol version and announces tools', async () => {
    const { status, body } = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'claude-code', version: '2' },
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'handoff' } },
    });
  });

  it('accepts notifications with 202 and no body', async () => {
    const { status, body } = await rpc('notifications/initialized', undefined, { id: null });
    expect(status).toBe(202);
    expect(body).toBeNull();
  });

  it('lists the three tools with input schemas', async () => {
    const { body } = await rpc('tools/list');
    expect(body.result.tools.map((x: { name: string }) => x.name)).toEqual(['ask_user', 'report_progress', 'get_task']);
    for (const tool of body.result.tools) {
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.inputSchema.type).toBe('object');
    }
  });

  it('answers ping, and reports unknown methods as JSON-RPC errors', async () => {
    expect((await rpc('ping')).body).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    expect((await rpc('resources/list')).body).toMatchObject({ id: 1, error: { code: -32601 } });
  });

  it('answers a batch in order, skipping notifications', async () => {
    const res = await app.request(`/mcp/${run.runToken}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 'a', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
      ]),
    });
    const body = (await res.json()) as { id: string }[];
    expect(body.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('a body that is not JSON-RPC is a parse error, not a crash', async () => {
    const res = await app.request(`/mcp/${run.runToken}`, { method: 'POST', body: '{nope' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: -32700 } });
  });

  it('GET (a server-push stream we do not offer) is 405', async () => {
    expect((await app.request(`/mcp/${run.runToken}`)).status).toBe(405);
  });
});

describe('MCP access', () => {
  it('an unknown token is refused', async () => {
    expect((await rpc('tools/list', undefined, { token: 'wrong-token' })).status).toBe(404);
  });

  it('the token of a run that has ended no longer works', async () => {
    await t.db.update(runs).set({ status: 'finished' }).where(eq(runs.id, run.id));
    expect((await rpc('tools/list')).status).toBe(404);
  });

  it('refuses anything that arrived through a proxy or tunnel', async () => {
    expect((await rpc('tools/list', undefined, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status).toBe(404);
    expect((await rpc('tools/list', undefined, { headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(404);
  });
});

describe('ask_user', () => {
  it('stores the question, flags the run, tells the task stream, and tells the agent to stop', async () => {
    const { body } = await call('ask_user', { question: 'Which colour?', options: ['Blue', 'Red'] });
    expect(textOf(body)).toBe(
      'Question sent to the user. Stop working now and end your turn; you will be resumed with their answer.',
    );
    expect(await t.db.select().from(questions).where(eq(questions.taskId, task.id))).toMatchObject([
      { runId: run.id, question: 'Which colour?', options: ['Blue', 'Red'], answer: null },
    ]);
    expect((await t.db.select().from(runs).where(eq(runs.id, run.id)))[0]!.asked).toBe(true);
    expect(published).toMatchObject([{ type: 'question.created', data: { question: 'Which colour?', options: ['Blue', 'Red'] } }]);
  });

  it('does not change the task status itself (the runner does, when the run ends)', async () => {
    await call('ask_user', { question: 'Which colour?' });
    expect((await t.db.select().from(tasks).where(eq(tasks.id, task.id)))[0]!.status).toBe('running');
  });

  it('rejects an empty question as a tool error the agent can read', async () => {
    const { body } = await call('ask_user', { question: '  ' });
    expect(body.result.isError).toBe(true);
    expect(await t.db.select().from(questions).where(eq(questions.taskId, task.id))).toEqual([]);
    expect((await t.db.select().from(runs).where(eq(runs.id, run.id)))[0]!.asked).toBe(false);
  });
});

describe('report_progress', () => {
  it('records the line, puts it on the card, and streams it', async () => {
    const { body } = await call('report_progress', { summary: 'Found the broken button.' });
    expect(body.result.isError).toBeUndefined();
    expect(await t.db.select().from(progressUpdates).where(eq(progressUpdates.taskId, task.id))).toMatchObject([
      { runId: run.id, summary: 'Found the broken button.' },
    ]);
    expect((await t.db.select().from(tasks).where(eq(tasks.id, task.id)))[0]!.latestProgress).toBe('Found the broken button.');
    expect(published.map((e) => e.type)).toEqual(expect.arrayContaining(['progress.created', 'task.updated']));
  });

  it('rejects a missing summary', async () => {
    expect((await call('report_progress', {})).body.result.isError).toBe(true);
  });
});

describe('get_task', () => {
  it('returns the task text, answered questions and comments', async () => {
    await t.db.insert(questions).values([
      { taskId: task.id, runId: run.id, question: 'Colour?', answer: 'Blue', answeredBy: user.id, answeredAt: new Date() },
      { taskId: task.id, runId: run.id, question: 'Font?' },
    ]);
    await t.db.insert(comments).values({ taskId: task.id, userId: user.id, body: 'Check tablets.' });

    const data = JSON.parse(textOf((await call('get_task')).body));
    expect(data).toEqual({
      title: 'Fix login',
      description: 'Dead on mobile.',
      acceptanceCriteria: 'Tap logs in.',
      attachments: [],
      questions: [
        { question: 'Colour?', answer: 'Blue' },
        { question: 'Font?', answer: null },
      ],
      comments: [{ author: 'Ana', body: 'Check tablets.' }],
    });
  });
});

describe('tools/call', () => {
  it('an unknown tool is a tool error', async () => {
    const { body } = await call('delete_everything');
    expect(body.result.isError).toBe(true);
    expect(textOf(body)).toMatch(/unknown tool/i);
  });
});
