import { z } from 'zod';

// Value lists shared by the DB schema (pg enums), API validation and the UI.
// The task state machine (M2) is the only thing allowed to move a task between statuses.

export const USER_ROLES = ['requester', 'dev'] as const;
export const userRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof userRoleSchema>;

export const TASK_STATUSES = [
  'backlog',
  'queued',
  'running',
  'needs_input',
  'plan_review',
  'review',
  'done',
  'failed',
] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const TASK_MODES = ['build', 'plan'] as const;
export const taskModeSchema = z.enum(TASK_MODES);
export type TaskMode = z.infer<typeof taskModeSchema>;

export const AGENT_IDS = ['claude', 'codex'] as const;
export const agentIdSchema = z.enum(AGENT_IDS);
export type AgentId = z.infer<typeof agentIdSchema>;

export const RUN_KINDS = ['start', 'resume'] as const;
export const runKindSchema = z.enum(RUN_KINDS);
export type RunKind = z.infer<typeof runKindSchema>;

export const RUN_STATUSES = ['running', 'finished', 'failed', 'cancelled'] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

// Board columns (SPEC §3). `failed` shows in "In progress" with a red badge.
export const BOARD_COLUMNS = ['backlog', 'in_progress', 'needs_input', 'review', 'done'] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

const COLUMN_BY_STATUS: Record<TaskStatus, BoardColumn> = {
  backlog: 'backlog',
  queued: 'in_progress',
  running: 'in_progress',
  failed: 'in_progress',
  needs_input: 'needs_input',
  plan_review: 'needs_input',
  review: 'review',
  done: 'done',
};

export function columnForStatus(status: TaskStatus): BoardColumn {
  return COLUMN_BY_STATUS[status];
}
