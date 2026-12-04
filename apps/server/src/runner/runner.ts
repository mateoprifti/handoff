import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentId, TaskEvent } from '@handoff/shared';
import { and, asc, desc, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { attachments, comments, projects, questions, runEvents, runs, tasks, users } from '../db/schema';
import type { RunJob } from '../queue/types';
import { taskChannel, type Hub } from '../sse/hub';
import { resumeIfAnswered } from '../tasks/questions';
import { RETRY_MESSAGE, type TaskService } from '../tasks/service';
import type { Delivery, DeliverInput } from './delivery';
import { buildPrompt } from './prompt';
import { isPrepared, runSetup } from './setup';
import type { AgentAdapter, AgentEvent, AgentProcess, RunOptions } from './types';
import { WorktreeError, ensureWorktree, removeWorktree } from './worktree';

export interface Runner {
  /** Handles one queued job from start to finish (SPEC §4.1). Never throws. */
  run(job: RunJob): Promise<void>;
  /** Stops the task's active run, if any. The task's status is the caller's business. */
  cancel(taskId: number): void;
  /** Call once at startup: nothing can still be running, so fail whatever claims to be. */
  recoverOrphans(): Promise<void>;
  /** Deletes a finished task's worktree (its branch stays). Never throws. */
  cleanup(taskId: number): Promise<void>;
  /** Deletes the worktrees of every finished task; for startup, in case a cleanup was missed. */
  cleanupFinished(): Promise<void>;
}

export interface RunnerDeps {
  db: Db;
  hub: Hub;
  tasks: TaskService;
  adapters: Partial<Record<AgentId, AgentAdapter>>;
  /** The whole environment handed to agent processes. */
  agentEnv: () => Record<string, string>;
  /** Where the run's agent reaches the Handoff MCP tools. Without it, runs have no tools. */
  mcpUrl?: (runToken: string) => string;
  /** Hands finished work over for review (push, pull request, preview link). */
  deliver?: (input: DeliverInput) => Promise<Delivery>;
  /** Attachments live in `<attachmentsDir>/<taskId>/`. */
  attachmentsDir?: string;
}

/** A failure with a message that is safe and useful to show on the card. */
class RunFailure extends Error {}

interface ActiveRun {
  cancelled: boolean;
  proc?: AgentProcess;
  /** Stops the project's setup command while it runs. */
  setup?: AbortController;
}

/** Shown on the card when the setup command fails; the details are in the run's log. */
export const SETUP_FAILED =
  'Getting the project ready on the server failed, so the agent did not start. A developer can see why in the log.';

export function createRunner(deps: RunnerDeps): Runner {
  const { db, hub } = deps;
  const active = new Map<number, ActiveRun>();

  async function execute(job: RunJob, entry: ActiveRun): Promise<TaskEvent | null> {
    const [row] = await db
      .select({ task: tasks, project: projects })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(eq(tasks.id, job.taskId));
    if (!row) return null;
    const { task, project } = row;

    const worktree = await ensureWorktree({
      repoPath: project.repoPath,
      worktreesRoot: project.worktreesRoot,
      projectSlug: project.slug,
      taskId: task.id,
      title: task.title,
      defaultBranch: project.defaultBranch,
    });
    if (task.branch !== worktree.branch) {
      await db.update(tasks).set({ branch: worktree.branch }).where(eq(tasks.id, task.id));
    }

    const agent = task.agentOverride ?? project.defaultAgent;
    const adapter = deps.adapters[agent];
    if (!adapter) throw new RunFailure(`The "${agent}" agent is not available on this server.`);

    let resumeSessionId: string | null = null;
    if (job.kind === 'resume') {
      const [previous] = await db
        .select({ sessionId: runs.sessionId })
        .from(runs)
        .where(and(eq(runs.taskId, task.id), isNotNull(runs.sessionId)))
        .orderBy(desc(runs.startedAt))
        .limit(1);
      resumeSessionId = previous?.sessionId ?? null;
      if (!resumeSessionId) throw new RunFailure('There is no earlier agent session to continue.');
    }

    const [qa, taskComments, files] = await Promise.all([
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
      db
        .select({ name: attachments.name, path: attachments.path })
        .from(attachments)
        .where(eq(attachments.taskId, task.id))
        .orderBy(asc(attachments.createdAt)),
    ]);

    const [run] = await db
      .insert(runs)
      .values({
        taskId: task.id,
        kind: job.kind,
        agent,
        sessionId: resumeSessionId,
        runToken: randomBytes(32).toString('base64url'),
      })
      .returning();
    const runId = run!.id;
    const mcpUrl = deps.mcpUrl?.(run!.runToken);

    const finishRun = (values: Partial<typeof runs.$inferInsert>) =>
      db.update(runs).set({ finishedAt: new Date(), ...values }).where(eq(runs.id, runId));

    let seq = 0;
    const record = async (event: AgentEvent) => {
      seq += 1;
      await db.insert(runEvents).values({ runId, seq, type: event.type, payload: event });
      hub.publish(taskChannel(task.id), { type: 'run.event', data: { runId, seq, event } });
    };

    // Install packages and the like, once per task copy, before the agent starts.
    const setupCommand = project.setupCommand.trim();
    if (setupCommand && !(await isPrepared(worktree.path))) {
      entry.setup = new AbortController();
      await record({ type: 'tool_use', name: 'Project setup', input: { command: setupCommand } });
      const setup = await runSetup({
        worktreePath: worktree.path,
        repoPath: project.repoPath,
        command: setupCommand,
        env: deps.agentEnv(),
        signal: entry.setup.signal,
      });
      entry.setup = undefined;
      await record({
        type: 'tool_result',
        name: 'Project setup',
        ok: setup.ok,
        summary: setup.ok ? setup.output.slice(-2_000) || 'Done' : `Failed: ${setup.reason}\n\n${setup.output}`,
      });
      if (entry.cancelled) {
        await finishRun({ status: 'cancelled' });
        return null;
      }
      if (!setup.ok) {
        await finishRun({ status: 'failed' });
        throw new RunFailure(SETUP_FAILED);
      }
    }

    // The run token in the URL is what ties the agent's tool calls to this run (SPEC §4.3).
    const configDir = await mkdtemp(join(tmpdir(), 'handoff-run-'));
    const mcpConfigPath = join(configDir, 'mcp.json');
    await writeFile(
      mcpConfigPath,
      JSON.stringify({ mcpServers: mcpUrl ? { handoff: { type: 'http', url: mcpUrl } } : {} }),
      { mode: 0o600 },
    );

    let result: Extract<AgentEvent, { type: 'result' }> | undefined;
    let lastError: string | undefined;
    let code: number | null;
    try {
      const opts: RunOptions = {
        cwd: worktree.path,
        prompt: buildPrompt({
          project,
          task,
          qa,
          comments: taskComments,
          attachments: files,
          mode: task.mode,
          tools: mcpUrl !== undefined,
        }),
        model: task.modelOverride ?? project.defaultModel ?? undefined,
        mode: task.mode,
        mcpConfigPath,
        allowedCommands: project.allowedCommands,
        readDirs:
          files.length && deps.attachmentsDir
            ? [join(deps.attachmentsDir, String(task.id))]
            : undefined,
        env: deps.agentEnv(),
      };
      const proc =
        resumeSessionId === null
          ? adapter.start(opts)
          : adapter.resume(resumeSessionId, job.message ?? RETRY_MESSAGE, opts);
      entry.proc = proc;
      if (entry.cancelled) proc.kill(); // cancelled while we were preparing

      for await (const event of proc.events) {
        await record(event);

        if (event.type === 'session') {
          await db.update(runs).set({ sessionId: event.sessionId }).where(eq(runs.id, runId));
        } else if (event.type === 'usage') {
          await db
            .update(runs)
            .set({
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              costUsd: event.costUsd?.toFixed(4),
            })
            .where(eq(runs.id, runId));
        } else if (event.type === 'result') {
          result = event;
          if (event.text) await db.update(runs).set({ summary: event.text }).where(eq(runs.id, runId));
        } else if (event.type === 'error') {
          lastError = event.message;
        }
      }
      ({ code } = await proc.exit);
    } catch (error) {
      await finishRun({ status: 'failed' });
      throw error;
    } finally {
      await rm(configDir, { recursive: true, force: true });
    }

    if (entry.cancelled) {
      await finishRun({ status: 'cancelled', exitCode: code });
      return null; // the cancel already moved the task
    }

    const [{ asked } = { asked: false }] = await db
      .select({ asked: runs.asked })
      .from(runs)
      .where(eq(runs.id, runId));

    if (asked) {
      await finishRun({ status: 'finished', exitCode: code });
      return { type: 'ask_user' };
    }
    if (code === 0 && result?.ok) {
      await finishRun({ status: 'finished', exitCode: code });
      if (task.mode === 'plan') return { type: 'plan_ready' };

      // Delivery problems never undo finished work: the task still goes to review, with a note.
      let notes: string[] = [];
      if (deps.deliver) {
        try {
          const delivery = await deps.deliver({
            worktreePath: worktree.path,
            branch: worktree.branch,
            defaultBranch: project.defaultBranch,
            taskId: task.id,
            title: task.title,
            body: [task.description.trim(), result.text?.trim()].filter(Boolean).join('\n\n---\n\n'),
            previewUrlPattern: project.previewUrlPattern,
          });
          notes = delivery.notes;
          if (delivery.prUrl || delivery.previewUrl) {
            await db
              .update(tasks)
              .set({
                ...(delivery.prUrl ? { prUrl: delivery.prUrl } : {}),
                ...(delivery.previewUrl ? { previewUrl: delivery.previewUrl } : {}),
              })
              .where(eq(tasks.id, task.id));
          }
        } catch (error) {
          console.error(`delivery for task ${task.id} failed:`, error);
          notes = ['The work is saved on the server but could not be prepared for review automatically.'];
        }
      }
      return { type: 'finished', notes };
    }
    await finishRun({ status: 'failed', exitCode: code });
    return {
      type: 'error',
      reason:
        lastError ??
        (result && !result.ok && result.text ? result.text : undefined) ??
        (code === 0
          ? 'The agent stopped without finishing the task.'
          : `The agent stopped unexpectedly (exit code ${code}).`),
    };
  }

  async function cleanup(taskId: number): Promise<void> {
    if (active.has(taskId)) return; // never pull the folder out from under a running agent
    try {
      const [row] = await db
        .select({ task: tasks, project: projects })
        .from(tasks)
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(eq(tasks.id, taskId));
      if (!row || row.task.status !== 'done') return;
      await removeWorktree({
        repoPath: row.project.repoPath,
        worktreesRoot: row.project.worktreesRoot,
        projectSlug: row.project.slug,
        taskId,
      });
    } catch (error) {
      console.error(`could not remove the worktree of task ${taskId}:`, error);
    }
  }

  return {
    cleanup,

    async cleanupFinished() {
      const finished = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.status, 'done'));
      for (const { id } of finished) await cleanup(id);
    },

    async run(job) {
      // "picked" also guards against stale jobs: a task cancelled while queued is not queued anymore.
      const picked = await deps.tasks.applyEvent(job.taskId, { type: 'picked' }, null);
      if (picked === null || picked instanceof Error) return;

      const entry: ActiveRun = { cancelled: false };
      active.set(job.taskId, entry);
      let outcome: TaskEvent | null;
      try {
        outcome = await execute(job, entry);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (!(error instanceof RunFailure || error instanceof WorktreeError)) console.error(`run for task ${job.taskId} failed:`, error);
        outcome = entry.cancelled ? null : { type: 'error', reason };
      } finally {
        active.delete(job.taskId);
      }
      if (outcome) await deps.tasks.applyEvent(job.taskId, outcome, null);
      // The requester may have answered while the agent was still wrapping up.
      if (outcome?.type === 'ask_user') await resumeIfAnswered(deps, job.taskId, null);
    },

    cancel(taskId) {
      const entry = active.get(taskId);
      if (!entry) return;
      entry.cancelled = true;
      entry.setup?.abort();
      entry.proc?.kill();
    },

    async recoverOrphans() {
      await db
        .update(runs)
        .set({ status: 'failed', finishedAt: new Date() })
        .where(eq(runs.status, 'running'));
      const stuck = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.status, 'running'));
      for (const { id } of stuck) {
        await deps.tasks.applyEvent(
          id,
          { type: 'error', reason: 'The server restarted while the agent was working.' },
          null,
        );
      }
    },
  };
}
