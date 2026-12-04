import {
  AGENT_IDS,
  RUN_KINDS,
  RUN_STATUSES,
  TASK_MODES,
  TASK_STATUSES,
  USER_ROLES,
} from '@handoff/shared';
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// SPEC §5. Tasks use a short integer id so branches and worktrees read
// `handoff/42-fix-login`; everything else uses uuids.

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const userRole = pgEnum('user_role', USER_ROLES);
export const taskStatus = pgEnum('task_status', TASK_STATUSES);
export const taskMode = pgEnum('task_mode', TASK_MODES);
export const agentId = pgEnum('agent_id', AGENT_IDS);
export const runKind = pgEnum('run_kind', RUN_KINDS);
export const runStatus = pgEnum('run_status', RUN_STATUSES);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  role: userRole('role').notNull().default('requester'),
  passwordHash: text('password_hash').notNull(),
  telegramChatId: text('telegram_chat_id'),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    // SHA-256 of the cookie token; the raw token is never stored.
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const projects = pgTable('projects', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  repoPath: text('repo_path').notNull(),
  defaultBranch: text('default_branch').notNull().default('main'),
  worktreesRoot: text('worktrees_root').notNull(),
  defaultAgent: agentId('default_agent').notNull().default('claude'),
  defaultModel: text('default_model'),
  agentInstructions: text('agent_instructions').notNull().default(''),
  // Command prefixes agents may run in this project, e.g. `pnpm`, `npm test`.
  allowedCommands: jsonb('allowed_commands').$type<string[]>().notNull().default([]),
  // Shell script Handoff runs in each new task copy before the agent starts (install packages,
  // create .env, ...). Run by the runner, not the agent, so it is not limited to allowedCommands.
  setupCommand: text('setup_command').notNull().default(''),
  // e.g. https://{branch}.preview.example.com
  previewUrlPattern: text('preview_url_pattern'),
  createdAt: createdAt(),
});

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

export const tasks = pgTable(
  'tasks',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    acceptanceCriteria: text('acceptance_criteria').notNull().default(''),
    status: taskStatus('status').notNull().default('backlog'),
    priority: integer('priority').notNull().default(0),
    // Ordering within a column; fractional so a move rewrites one row.
    position: doublePrecision('position').notNull().default(0),
    agentOverride: agentId('agent_override'),
    modelOverride: text('model_override'),
    mode: taskMode('mode').notNull().default('build'),
    branch: text('branch'),
    prUrl: text('pr_url'),
    previewUrl: text('preview_url'),
    // Newest plain-language progress line from the agent, shown on the card.
    latestProgress: text('latest_progress'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('tasks_project_status_idx').on(t.projectId, t.status, t.position)],
);

export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('attachments_task_idx').on(t.taskId)],
);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    kind: runKind('kind').notNull(),
    agent: agentId('agent').notNull(),
    sessionId: text('session_id'),
    runToken: text('run_token').notNull().unique(),
    status: runStatus('status').notNull().default('running'),
    asked: boolean('asked').notNull().default(false),
    exitCode: integer('exit_code'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: numeric('cost_usd', { precision: 10, scale: 4 }),
    // The agent's final message: what it did, or the plan in plan mode.
    summary: text('summary'),
  },
  (t) => [index('runs_task_idx').on(t.taskId, t.startedAt)],
);

export const runEvents = pgTable(
  'run_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('run_events_run_seq_idx').on(t.runId, t.seq)],
);

// Plain-language progress lines the agent reports (SPEC §4.3 report_progress).
export const progressUpdates = pgTable(
  'progress_updates',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    summary: text('summary').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('progress_updates_task_idx').on(t.taskId, t.id)],
);

export const questions = pgTable(
  'questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    options: jsonb('options').$type<string[]>(),
    answer: text('answer'),
    answeredBy: uuid('answered_by').references(() => users.id),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('questions_task_idx').on(t.taskId, t.createdAt)],
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('comments_task_idx').on(t.taskId, t.createdAt)],
);

// Audit log of status transitions. Written only alongside a state-machine transition.
export const taskEvents = pgTable(
  'task_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    fromStatus: taskStatus('from_status').notNull(),
    toStatus: taskStatus('to_status').notNull(),
    // null when the runner (not a person) caused the transition
    actorId: uuid('actor_id').references(() => users.id),
    detail: jsonb('detail'),
    createdAt: createdAt(),
  },
  (t) => [index('task_events_task_idx').on(t.taskId, t.createdAt)],
);

export type User = typeof users.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Run = typeof runs.$inferSelect;
