import type { ApiError } from '@handoff/shared';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { Turnstile } from '../auth/turnstile';
import type { Db } from '../db/client';
import type { User } from '../db/schema';
import type { Hub } from '../sse/hub';
import type { TaskService } from '../tasks/service';

export interface AppDeps {
  db: Db;
  hub: Hub;
  tasks: TaskService;
  /** Origin of the web app; the only origin allowed to send form-style requests. */
  webOrigin: string;
  /** Uploaded files live in `<attachmentsDir>/<taskId>/`. */
  attachmentsDir: string;
  /** Where repositories copied from a Git link go, and where existing ones are looked for. */
  reposRoot: string;
  /** Where task work copies go unless a project says otherwise. */
  worktreesRoot: string;
  /** When set, logging in also needs a Cloudflare Turnstile token. */
  turnstile?: Turnstile | null;
}

export type AppEnv = { Variables: { user: User } };
export type AppContext = Context<AppEnv>;

export type ErrorCode =
  | 'invalid_input'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'invalid_transition'
  | 'rate_limited'
  | 'internal';

const STATUS: Record<ErrorCode, ContentfulStatusCode> = {
  invalid_input: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  invalid_transition: 409,
  rate_limited: 429,
  internal: 500,
};

/** Every error the API returns has this shape. */
export function fail(c: Context, code: ErrorCode, message: string, details?: unknown): Response {
  const body: ApiError = { error: { code, message, ...(details !== undefined ? { details } : {}) } };
  return c.json(body, STATUS[code]);
}

export interface FieldProblem {
  /** The field the problem is about, as named in the request body. */
  path: string;
  /** What is wrong, in plain words. */
  message: string;
}

/**
 * A 400 that says exactly which fields are wrong and why. The overall message is the problems
 * themselves, so even a client that shows only the message tells the person what to fix.
 */
export function invalid(c: Context, problems: FieldProblem[], code: 'invalid_input' | 'conflict' = 'invalid_input'): Response {
  const message = [...new Set(problems.map((problem) => problem.message))].join(' ');
  return fail(c, code, message, problems);
}

export const notFound = (c: Context) => fail(c, 'not_found', 'Not found');

/** Validated JSON body, or the 400 response to return. */
export async function readBody<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<{ data: z.infer<S> } | { response: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { response: fail(c, 'invalid_input', 'The request body must be JSON') };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { response: invalid(c, parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }))) };
  }
  return { data: parsed.data };
}
