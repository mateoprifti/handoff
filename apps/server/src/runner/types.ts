import type { AgentId, TaskMode } from '@handoff/shared';

// SPEC §4.2. Everything outside runner/adapters/ talks to agents through these types only.

export interface AgentAdapter {
  id: AgentId;
  start(opts: RunOptions): AgentProcess;
  resume(sessionId: string, message: string, opts: RunOptions): AgentProcess;
}

export interface RunOptions {
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode: TaskMode;
  mcpConfigPath: string;
  /** Command prefixes from project settings the agent may run, e.g. `pnpm`, `npm test`. */
  allowedCommands?: string[];
  /** Folders outside the worktree the agent may read, e.g. the task's attachments. */
  readDirs?: string[];
  /** The complete environment of the child process. Nothing is inherited. */
  env: Record<string, string>;
}

export interface AgentProcess {
  /** Normalized events. Must be consumed: the child's output is read as this is iterated. */
  events: AsyncIterable<AgentEvent>;
  /** Rejects if the process ends without ever reporting a session. */
  sessionId: Promise<string>;
  /** SIGTERM, then SIGKILL after a grace period. */
  kill(): void;
  exit: Promise<{ code: number | null }>;
}

export type AgentEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; name: string; input: unknown }
  | { type: 'tool_result'; name: string; ok: boolean; summary: string }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; costUsd?: number }
  | { type: 'result'; ok: boolean; text?: string }
  | { type: 'error'; message: string };
