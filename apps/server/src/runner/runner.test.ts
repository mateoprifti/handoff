import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskStatus } from '@handoff/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runEvents, runs, taskEvents, tasks, type Project, type User } from '../db/schema';
import { createHub, type HubEvent } from '../sse/hub';
import { createTaskService, type TaskService } from '../tasks/service';
import { createTestDb, insertProject, insertTask, insertUser, type TestDb } from '../test/db';
import type { Delivery, DeliverInput } from './delivery';
import { SETUP_FAILED, createRunner, type Runner, type RunnerDeps } from './runner';
import type { AgentAdapter, AgentEvent, AgentProcess, RunOptions } from './types';

// ---- a scripted stand-in for an agent CLI (the real ones are tested in adapters/) ----

interface Script {
  events: AgentEvent[];
  code: number | null;
  /** runs after the first event was delivered, while the "agent" is still working */
  during?: () => Promise<void>;
  /** never finish on its own; only kill() ends the run */
  hang?: boolean;
}

interface Call {
  via: 'start' | 'resume';
  opts: RunOptions;
  sessionId?: string;
  message?: string;
  mcpConfig: string;
  killed: boolean;
}

function scriptedAdapter(script: () => Script, calls: Call[]): AgentAdapter {
  function run(call: Omit<Call, 'mcpConfig' | 'killed'>): AgentProcess {
    const s = script();
    const record: Call = {
      ...call,
      mcpConfig: readFileSync(call.opts.mcpConfigPath, 'utf8'),
      killed: false,
    };
    calls.push(record);

    let finish!: (value: { code: number | null }) => void;
    const exit = new Promise<{ code: number | null }>((resolve) => (finish = resolve));
    let onKill = () => {};
    const killedSignal = new Promise<void>((resolve) => (onKill = resolve));

    async function* events(): AsyncGenerator<AgentEvent> {
      let first = true;
      for (const event of s.events) {
        yield event;
        if (first && s.during) await s.during();
        first = false;
      }
      if (s.hang) await killedSignal;
      finish({ code: record.killed ? null : s.code });
    }
    const session = s.events.find((e) => e.type === 'session');
    return {
      events: events(),
      sessionId: session?.type === 'session' ? Promise.resolve(session.sessionId) : new Promise(() => {}),
      exit,
      kill() {
        record.killed = true;
        onKill();
      },
    };
  }
  return {
    id: 'claude',
    start: (opts) => run({ via: 'start', opts }),
    resume: (sessionId, message, opts) => run({ via: 'resume', opts, sessionId, message }),
  };
}

const OK: Script = {
  events: [
    { type: 'session', sessionId: 'sess-1' },
    { type: 'tool_use', name: 'Edit', input: { file: 'a.txt' } },
    { type: 'text', text: 'All done.' },
    { type: 'usage', inputTokens: 100, outputTokens: 20, costUsd: 0.0123 },
    { type: 'result', ok: true, text: 'All done.' },
  ],
  code: 0,
};

// ---- fixtures ----

let t: TestDb;
let user: User;
let project: Project;
let repo: string;
let worktreesRoot: string;
let script: Script;
let calls: Call[];
let runner: Runner;
let service: TaskService;
let published: HubEvent[];
let delivered: DeliverInput[];
let delivery: () => Promise<Delivery>;
let makeRunner: (extra?: Partial<RunnerDeps>) => Runner;
const NOTHING_TO_DELIVER: Delivery = { hasChanges: true, pushed: false, prUrl: null, previewUrl: null, notes: [] };

beforeAll(async () => {
  t = await createTestDb();
  user = await insertUser(t.db, { name: 'Ana' });

  const base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-runner-')));
  repo = join(base, 'repo');
  worktreesRoot = join(base, 'worktrees');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');

  project = await insertProject(t.db, {
    slug: 'shop',
    name: 'Shop',
    repoPath: repo,
    worktreesRoot,
    defaultModel: 'sonnet',
    agentInstructions: 'Use pnpm.',
    allowedCommands: ['pnpm'],
  });
});
afterAll(() => t.drop());

beforeEach(() => {
  script = OK;
  calls = [];
  published = [];
  delivered = [];
  delivery = async () => NOTHING_TO_DELIVER;
  const hub = createHub();
  const realPublish = hub.publish;
  hub.publish = (channel, event) => {
    if (channel.startsWith('task:')) published.push(event);
    realPublish(channel, event);
  };
  // Wired like the real server: the service's cancel effect reaches the runner.
  service = createTaskService({
    db: t.db,
    hub,
    effects: { enqueueRun: async () => {}, cancelRun: (taskId) => runner.cancel(taskId) },
  });
  makeRunner = (extra = {}) =>
    createRunner({
      db: t.db,
      hub,
      tasks: service,
      adapters: { claude: scriptedAdapter(() => script, calls) },
      agentEnv: () => ({ PATH: '/usr/bin', HOME: '/home/agent' }),
      deliver: (input) => {
        delivered.push(input);
        return delivery();
      },
      ...extra,
    });
  runner = makeRunner();
});

const newTask = (status: TaskStatus = 'queued', extra: Partial<typeof tasks.$inferInsert> = {}) =>
  insertTask(t.db, {
    projectId: project.id,
    createdBy: user.id,
    title: 'Fix login',
    description: 'Button is dead on mobile.',
    status,
    ...extra,
  });

const taskRow = async (id: number) => (await t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const runRows = (taskId: number) =>
  t.db.select().from(runs).where(eq(runs.taskId, taskId)).orderBy(runs.startedAt);
const lastTaskEvent = async (taskId: number) =>
  (await t.db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId)).orderBy(taskEvents.id)).at(-1);

describe('runner: a start job', () => {
  it('runs the agent in the task worktree and leaves the task in review', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });

    const after = await taskRow(task.id);
    expect(after.status).toBe('review');
    expect(after.branch).toBe(`handoff/${task.id}-fix-login`);

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.via).toBe('start');
    expect(call.opts.cwd).toBe(join(worktreesRoot, 'shop', String(task.id)));
    expect(existsSync(join(call.opts.cwd, 'README.md'))).toBe(true);
  });

  it('gives the agent the task, project settings and only the minimal environment', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    const { opts } = calls[0]!;
    expect(opts.prompt).toContain('Fix login');
    expect(opts.prompt).toContain('Button is dead on mobile.');
    expect(opts.prompt).toContain('Use pnpm.');
    expect(opts.model).toBe('sonnet');
    expect(opts.mode).toBe('build');
    expect(opts.allowedCommands).toEqual(['pnpm']);
    expect(opts.env).toEqual({ PATH: '/usr/bin', HOME: '/home/agent' });
  });

  it('task overrides win over project defaults', async () => {
    const task = await newTask('queued', { modelOverride: 'opus' });
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls[0]!.opts.model).toBe('opus');
  });

  it('records the run: session, exit code, usage and a unique token', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    const [run] = await runRows(task.id);
    expect(run).toMatchObject({
      kind: 'start',
      agent: 'claude',
      status: 'finished',
      sessionId: 'sess-1',
      exitCode: 0,
      inputTokens: 100,
      outputTokens: 20,
      costUsd: '0.0123',
      asked: false,
    });
    expect(run!.finishedAt).toBeInstanceOf(Date);
    expect(run!.runToken.length).toBeGreaterThanOrEqual(40);
  });

  it('stores every event in order and streams the same events to the task channel', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    const [run] = await runRows(task.id);
    const stored = await t.db.select().from(runEvents).where(eq(runEvents.runId, run!.id)).orderBy(runEvents.seq);

    expect(stored.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(stored.map((e) => e.type)).toEqual(['session', 'tool_use', 'text', 'usage', 'result']);
    expect(stored[1]!.payload).toEqual({ type: 'tool_use', name: 'Edit', input: { file: 'a.txt' } });

    const streamed = published.filter((e) => e.type === 'run.event');
    expect(streamed.map((e) => e.data)).toEqual(
      stored.map((e) => ({ runId: run!.id, seq: e.seq, event: e.payload })),
    );
  });

  it('writes a per-run MCP config and removes it afterwards', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(JSON.parse(calls[0]!.mcpConfig)).toEqual({ mcpServers: {} });
    expect(existsSync(calls[0]!.opts.mcpConfigPath)).toBe(false);
  });

  it('includes earlier comments in the prompt', async () => {
    const task = await newTask();
    const { comments } = await import('../db/schema');
    await t.db.insert(comments).values({ taskId: task.id, userId: user.id, body: 'Check tablets too.' });
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls[0]!.opts.prompt).toContain('Ana: Check tablets too.');
  });
});

describe('runner: the handoff tools', () => {
  it('points the agent at the MCP endpoint for this run and tells it about the tools', async () => {
    runner = makeRunner({ mcpUrl: (token) => `http://127.0.0.1:3000/mcp/${token}` });
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    const [run] = await runRows(task.id);
    expect(JSON.parse(calls[0]!.mcpConfig)).toEqual({
      mcpServers: { handoff: { type: 'http', url: `http://127.0.0.1:3000/mcp/${run!.runToken}` } },
    });
    expect(calls[0]!.opts.prompt).toMatch(/report_progress/);
  });

  it('gives the agent read access to the task attachments and names them in the prompt', async () => {
    const { attachments } = await import('../db/schema');
    runner = makeRunner({ attachmentsDir: '/data/attachments' });
    const task = await newTask();
    await t.db.insert(attachments).values({ taskId: task.id, path: `/data/attachments/${task.id}/abc.png`, name: 'screenshot.png', mime: 'image/png', size: 10 });
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls[0]!.opts.readDirs).toEqual([`/data/attachments/${task.id}`]);
    expect(calls[0]!.opts.prompt).toContain(`/data/attachments/${task.id}/abc.png`);
    expect(calls[0]!.opts.prompt).toContain('screenshot.png');
  });

  it('a task without attachments gets no extra folders', async () => {
    runner = makeRunner({ attachmentsDir: '/data/attachments' });
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls[0]!.opts.readDirs).toBeUndefined();
  });
});

describe('runner: delivery', () => {
  it('hands finished work over and stores the pull request and preview links', async () => {
    delivery = async () => ({ hasChanges: true, pushed: true, prUrl: 'https://github.com/a/b/pull/7', previewUrl: 'https://x.preview.example.com', notes: [] });
    const task = await newTask('queued', { description: 'Button is dead on mobile.' });
    await runner.run({ taskId: task.id, kind: 'start' });

    expect(delivered).toMatchObject([
      { branch: `handoff/${task.id}-fix-login`, defaultBranch: 'main', taskId: task.id, title: 'Fix login', worktreePath: calls[0]!.opts.cwd },
    ]);
    expect(delivered[0]!.body).toContain('All done.');
    expect(await taskRow(task.id)).toMatchObject({ status: 'review', prUrl: 'https://github.com/a/b/pull/7', previewUrl: 'https://x.preview.example.com' });
  });

  it("keeps the agent's final message as the run summary", async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect((await runRows(task.id))[0]!.summary).toBe('All done.');
  });

  it('passes delivery notes on to the task history', async () => {
    delivery = async () => ({ hasChanges: false, pushed: false, prUrl: null, previewUrl: null, notes: ['The agent did not change any files.'] });
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(await lastTaskEvent(task.id)).toMatchObject({ event: 'finished', detail: { notes: ['The agent did not change any files.'] } });
  });

  it('a delivery that blows up still leaves the work in review, with a note', async () => {
    delivery = async () => {
      throw new Error('git exploded');
    };
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect((await taskRow(task.id)).status).toBe('review');
    expect(await lastTaskEvent(task.id)).toMatchObject({
      detail: { notes: ['The work is saved on the server but could not be prepared for review automatically.'] },
    });
  });

  it('does not deliver failed runs, runs that asked a question, or plans', async () => {
    script = { events: [{ type: 'session', sessionId: 's' }], code: 1 };
    await runner.run({ taskId: (await newTask()).id, kind: 'start' });

    const asking = await newTask();
    script = { ...OK, during: async () => void (await t.db.update(runs).set({ asked: true }).where(eq(runs.taskId, asking.id))) };
    await runner.run({ taskId: asking.id, kind: 'start' });

    script = OK;
    await runner.run({ taskId: (await newTask('queued', { mode: 'plan' })).id, kind: 'start' });

    expect(delivered).toEqual([]);
  });
});

describe('runner: how a run ends', () => {
  it('a non-zero exit fails the task with the agent error as the reason', async () => {
    script = {
      events: [{ type: 'session', sessionId: 's' }, { type: 'error', message: 'Not logged in' }],
      code: 1,
    };
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect((await taskRow(task.id)).status).toBe('failed');
    expect(await lastTaskEvent(task.id)).toMatchObject({ event: 'error', detail: { reason: 'Not logged in' } });
    expect((await runRows(task.id))[0]).toMatchObject({ status: 'failed', exitCode: 1 });
  });

  it('a non-zero exit with no error message still gives a reason', async () => {
    script = { events: [], code: 137 };
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(await lastTaskEvent(task.id)).toMatchObject({
      detail: { reason: 'The agent stopped unexpectedly (exit code 137).' },
    });
  });

  it('exit 0 with a failed result is a failure, not a review', async () => {
    script = {
      events: [{ type: 'session', sessionId: 's' }, { type: 'result', ok: false, text: 'Hit the usage limit' }],
      code: 0,
    };
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect((await taskRow(task.id)).status).toBe('failed');
    expect(await lastTaskEvent(task.id)).toMatchObject({ detail: { reason: 'Hit the usage limit' } });
  });

  it('exit 0 with no result at all is a failure', async () => {
    script = { events: [{ type: 'session', sessionId: 's' }], code: 0 };
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    expect((await taskRow(task.id)).status).toBe('failed');
  });

  it('a run that asked the user something ends in needs_input', async () => {
    const task = await newTask();
    script = { ...OK, during: async () => void (await t.db.update(runs).set({ asked: true }).where(eq(runs.taskId, task.id))) };
    await runner.run({ taskId: task.id, kind: 'start' });
    expect((await taskRow(task.id)).status).toBe('needs_input');
    expect((await runRows(task.id))[0]).toMatchObject({ status: 'finished' });
  });

  it('a successful plan-mode run ends in plan_review', async () => {
    const task = await newTask('queued', { mode: 'plan' });
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls[0]!.opts.mode).toBe('plan');
    expect((await taskRow(task.id)).status).toBe('plan_review');
  });
});

describe('runner: resume jobs', () => {
  it('resumes the latest session with the message, in the same worktree', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    await t.db.update(tasks).set({ status: 'queued' }).where(eq(tasks.id, task.id)); // test setup only

    await runner.run({ taskId: task.id, kind: 'resume', message: 'Use blue.' });

    expect(calls[1]).toMatchObject({ via: 'resume', sessionId: 'sess-1', message: 'Use blue.' });
    expect(calls[1]!.opts.cwd).toBe(calls[0]!.opts.cwd);
    expect((await runRows(task.id)).map((r) => r.kind)).toEqual(['start', 'resume']);
  });

  it('fails clearly when there is no session to resume', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'resume', message: 'x' });
    expect(calls).toHaveLength(0);
    expect(await lastTaskEvent(task.id)).toMatchObject({
      event: 'error',
      detail: { reason: 'There is no earlier agent session to continue.' },
    });
  });
});

describe('runner: things that stop a job before the agent starts', () => {
  it('does nothing for a task that is no longer queued (e.g. cancelled while waiting)', async () => {
    const task = await newTask('failed');
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls).toHaveLength(0);
    expect(await runRows(task.id)).toEqual([]);
    expect((await taskRow(task.id)).status).toBe('failed');
  });

  it('does nothing for a task that no longer exists', async () => {
    await expect(runner.run({ taskId: 999_999, kind: 'start' })).resolves.toBeUndefined();
  });

  it('fails the task when the worktree cannot be prepared', async () => {
    const broken = await insertProject(t.db, { repoPath: '/nonexistent/repo', worktreesRoot });
    const task = await insertTask(t.db, { projectId: broken.id, createdBy: user.id, status: 'queued' });
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls).toHaveLength(0);
    expect((await taskRow(task.id)).status).toBe('failed');
    expect(await lastTaskEvent(task.id)).toMatchObject({
      detail: { reason: '/nonexistent/repo is not a git repository' },
    });
  });

  it('fails the task when its agent is not available', async () => {
    const task = await newTask('queued', { agentOverride: 'codex' });
    await runner.run({ taskId: task.id, kind: 'start' });
    expect(calls).toHaveLength(0);
    expect(await lastTaskEvent(task.id)).toMatchObject({
      detail: { reason: 'The "codex" agent is not available on this server.' },
    });
  });
});

describe('runner: cancel', () => {
  it('cancelling a running task stops the agent; the task is failed as cancelled, not as an error', async () => {
    const task = await newTask();
    script = {
      events: [{ type: 'session', sessionId: 'sess-c' }],
      code: 0,
      hang: true,
      during: async () => void (await service.applyEvent(task.id, { type: 'cancel' }, user.id)),
    };
    await runner.run({ taskId: task.id, kind: 'start' });

    expect(calls[0]!.killed).toBe(true);
    expect((await taskRow(task.id)).status).toBe('failed');
    expect(await lastTaskEvent(task.id)).toMatchObject({ event: 'cancel', detail: { reason: 'cancelled' } });
    expect((await runRows(task.id))[0]).toMatchObject({ status: 'cancelled', sessionId: 'sess-c' });
  });

  it('cancel for a task with no active run is a no-op', () => {
    expect(() => runner.cancel(123_456)).not.toThrow();
  });
});

describe('runner: recovery after a restart', () => {
  it('fails runs and tasks that were mid-run when the server stopped, and nothing else', async () => {
    const stuck = await newTask('running');
    await t.db.insert(runs).values({ taskId: stuck.id, kind: 'start', agent: 'claude', runToken: `tok-${stuck.id}` });
    const waiting = await newTask('queued');
    const reviewed = await newTask('review');

    await runner.recoverOrphans();

    expect((await taskRow(stuck.id)).status).toBe('failed');
    expect(await lastTaskEvent(stuck.id)).toMatchObject({
      detail: { reason: 'The server restarted while the agent was working.' },
    });
    expect((await runRows(stuck.id))[0]).toMatchObject({ status: 'failed' });
    expect((await runRows(stuck.id))[0]!.finishedAt).toBeInstanceOf(Date);
    expect((await taskRow(waiting.id)).status).toBe('queued');
    expect((await taskRow(reviewed.id)).status).toBe('review');
  });
});

describe('runner: project setup command', () => {
  const PATH = '/usr/bin:/bin';
  const setupProject = (setupCommand: string) =>
    insertProject(t.db, { repoPath: repo, worktreesRoot, allowedCommands: ['pnpm'], setupCommand });
  const eventsOf = async (taskId: number) => {
    const [run] = await runRows(taskId);
    return (await t.db.select().from(runEvents).where(eq(runEvents.runId, run!.id)).orderBy(runEvents.seq)).map(
      (e) => e.payload as AgentEvent,
    );
  };

  it('runs once in the new copy before the agent, and shows up in the log', async () => {
    runner = makeRunner({ agentEnv: () => ({ PATH, HOME: tmpdir() }) });
    const p = await setupProject('echo "ready from $HANDOFF_REPO_PATH" > .setup-ran\necho installed');
    const task = await insertTask(t.db, { projectId: p.id, createdBy: user.id, status: 'queued' });

    await runner.run({ taskId: task.id, kind: 'start' });

    expect(calls).toHaveLength(1);
    expect(readFileSync(join(calls[0]!.opts.cwd, '.setup-ran'), 'utf8')).toBe(`ready from ${repo}\n`);
    const events = await eventsOf(task.id);
    expect(events[0]).toMatchObject({ type: 'tool_use', name: 'Project setup' });
    expect(events[1]).toMatchObject({ type: 'tool_result', name: 'Project setup', ok: true });
    expect((events[1] as { summary: string }).summary).toContain('installed');
    expect(events[2]).toMatchObject({ type: 'session' });
    expect((await taskRow(task.id)).status).toBe('review');

    // A resume in the same copy does not set it up again.
    await t.db.update(tasks).set({ status: 'queued' }).where(eq(tasks.id, task.id)); // test setup only
    await runner.run({ taskId: task.id, kind: 'resume', message: 'More.' });
    const [, second] = await runRows(task.id);
    const secondEvents = await t.db.select().from(runEvents).where(eq(runEvents.runId, second!.id));
    expect(secondEvents.some((e) => (e.payload as { name?: string }).name === 'Project setup')).toBe(false);
  });

  it('a failing setup fails the task in plain words, without starting the agent', async () => {
    runner = makeRunner({ agentEnv: () => ({ PATH, HOME: tmpdir() }) });
    const p = await setupProject('echo "composer: not found" >&2\nexit 127');
    const task = await insertTask(t.db, { projectId: p.id, createdBy: user.id, status: 'queued' });

    await runner.run({ taskId: task.id, kind: 'start' });

    expect(calls).toHaveLength(0);
    expect((await taskRow(task.id)).status).toBe('failed');
    expect(await lastTaskEvent(task.id)).toMatchObject({ event: 'error', detail: { reason: SETUP_FAILED } });
    const [run] = await runRows(task.id);
    expect(run!.status).toBe('failed');
    const result = (await eventsOf(task.id))[1] as { ok: boolean; summary: string };
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('exit code 127');
    expect(result.summary).toContain('composer: not found');
  });

  it('cancelling during setup stops it; the agent never starts', async () => {
    runner = makeRunner({ agentEnv: () => ({ PATH, HOME: tmpdir() }) });
    const p = await setupProject('sleep 30');
    const task = await insertTask(t.db, { projectId: p.id, createdBy: user.id, status: 'queued' });

    const running = runner.run({ taskId: task.id, kind: 'start' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await service.applyEvent(task.id, { type: 'cancel' }, user.id);
    await running;

    expect(calls).toHaveLength(0);
    expect(await lastTaskEvent(task.id)).toMatchObject({ event: 'cancel', detail: { reason: 'cancelled' } });
    expect((await runRows(task.id))[0]!.status).toBe('cancelled');
  });
});

describe('runner: cleaning up finished tasks', () => {
  it('removes the copy of an approved task and keeps its branch; leaves other tasks alone', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    const path = calls[0]!.opts.cwd;
    const { branch } = await taskRow(task.id);

    await runner.cleanup(task.id); // still in review: nothing happens
    expect(existsSync(path)).toBe(true);

    await service.applyEvent(task.id, { type: 'approve' }, user.id);
    await runner.cleanup(task.id);
    expect(existsSync(path)).toBe(false);
    expect(execFileSync('git', ['branch', '--list', branch!], { cwd: repo }).toString()).toContain(branch!);
  });

  it('at startup, removes copies that finished tasks left behind', async () => {
    const task = await newTask();
    await runner.run({ taskId: task.id, kind: 'start' });
    const path = calls[0]!.opts.cwd;
    await t.db.update(tasks).set({ status: 'done' }).where(eq(tasks.id, task.id)); // test setup only

    await runner.cleanupFinished();
    expect(existsSync(path)).toBe(false);
  });
});
