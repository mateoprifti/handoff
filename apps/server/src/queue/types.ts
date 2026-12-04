import { runKindSchema } from '@handoff/shared';
import { z } from 'zod';

// SPEC §4.1: one job = one agent run for a task.
export const runJobSchema = z.object({
  taskId: z.number().int().positive(),
  kind: runKindSchema,
  /** For a resume: what to tell the agent (the answer, or "continue"). */
  message: z.string().optional(),
});
export type RunJob = z.infer<typeof runJobSchema>;

export interface RunQueue {
  enqueue(job: RunJob, opts: { priority: number }): Promise<void>;
  /** Starts taking jobs, at most `concurrency` at a time. */
  start(handler: (job: RunJob) => Promise<void>, concurrency: number): Promise<void>;
  stop(): Promise<void>;
}
