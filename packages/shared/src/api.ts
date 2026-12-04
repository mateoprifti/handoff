import { z } from 'zod';
import { BOARD_COLUMNS, agentIdSchema, taskModeSchema, userRoleSchema } from './domain';

// Request bodies for the REST API (SPEC §6). Used by the server to validate and by the web app to type.

// Every message here is shown to a person next to the field it is about, so each one says
// what is wrong in plain words.

/** Required text. `what` completes "… is required": e.g. `A name`. */
const text = (what: string, max: number) =>
  z
    .string({ error: `${what} is required.` })
    .trim()
    .min(1, `${what} is required.`)
    .max(max, `${what} is too long (${max} characters at most).`);

const trimmed = (max: number) => z.string().trim().min(1).max(max);

const emailAddress = z
  .string({ error: 'An email address is required.' })
  .trim()
  .toLowerCase()
  .pipe(z.email('That does not look like an email address.'));

export const loginSchema = z.object({
  email: emailAddress,
  password: z.string({ error: 'A password is required.' }).min(1, 'A password is required.').max(500),
  /** Cloudflare Turnstile's one-time token, when the server asks for one (GET /auth/config). */
  turnstileToken: z.string().max(4096).optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

const absolutePath = z
  .string({ error: 'A folder is required.' })
  .trim()
  .max(1000)
  .regex(/^\/(?!.*(?:^|\/)\.\.(?:\/|$))/, 'Use the full path, starting with /, without "..".');

// A command prefix agents may run in this project, e.g. `pnpm` or `npm test`.
// Deliberately narrow: no shell syntax, nothing an adapter could misread as a pattern.
const allowedCommand = z
  .string()
  .trim()
  .min(1, 'A command cannot be empty.')
  .max(100)
  .regex(
    /^[A-Za-z0-9._/@=:+-]+( [A-Za-z0-9._/@=:+-]+)*$/,
    'Write commands as plain words, like pnpm or npm test. No symbols such as * ; | & or brackets.',
  );

const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and dashes (up to 40).');

const projectFields = {
  name: text('A name', 100),
  repoPath: absolutePath,
  defaultBranch: text('A branch name', 200),
  worktreesRoot: absolutePath,
  defaultAgent: agentIdSchema,
  defaultModel: trimmed(100).nullable(),
  agentInstructions: z.string().max(20_000, 'Instructions are too long (20,000 characters at most).'),
  allowedCommands: z.array(allowedCommand).max(50),
  previewUrlPattern: trimmed(500).nullable(),
  /** A shell script run in each new task copy before the agent starts. Empty: nothing to run. */
  setupCommand: z.string().max(10_000, 'The setup command is too long (10,000 characters at most).'),
};

const SOURCE_REQUIRED = 'Say where the code is: a folder on the server or a Git link.';

// Setting up a project needs one answer: where the code is. Whatever else is left out is
// worked out from the repository by the server (name, short name, main branch, commands).
export const createProjectSchema = z.object({
  /** A folder on the server, or a Git link to copy from. */
  source: z.string({ error: SOURCE_REQUIRED }).trim().min(1, SOURCE_REQUIRED).max(1000),
  name: projectFields.name.optional(),
  slug: slug.optional(),
  defaultBranch: projectFields.defaultBranch.optional(),
  worktreesRoot: projectFields.worktreesRoot.optional(),
  defaultAgent: projectFields.defaultAgent.default('claude'),
  defaultModel: projectFields.defaultModel.default(null),
  agentInstructions: projectFields.agentInstructions.default(''),
  allowedCommands: projectFields.allowedCommands.optional(),
  previewUrlPattern: projectFields.previewUrlPattern.default(null),
  setupCommand: projectFields.setupCommand.optional(),
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const inspectProjectSchema = createProjectSchema.pick({ source: true });

// Everything but the slug (it names worktree folders) can change later.
// Built from the default-free fields: a default here would overwrite what was not sent.
export const updateProjectSchema = z
  .object(projectFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update');
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

const taskFields = {
  title: text('A short name for the task', 200),
  description: z.string().max(50_000),
  acceptanceCriteria: z.string().max(20_000),
  priority: z.number().int().min(-10).max(10),
};

export const createTaskSchema = z.object({
  ...taskFields,
  description: taskFields.description.default(''),
  acceptanceCriteria: taskFields.acceptanceCriteria.default(''),
  priority: taskFields.priority.default(0),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export const updateTaskSchema = z
  .object({
    ...taskFields,
    // dev only
    agentOverride: agentIdSchema.nullable(),
    modelOverride: trimmed(100).nullable(),
    mode: taskModeSchema,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update');
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

/** Fields of updateTaskSchema only a dev may set. */
export const DEV_ONLY_TASK_FIELDS = ['agentOverride', 'modelOverride', 'mode'] as const;

export const moveTaskSchema = z.object({
  column: z.enum(BOARD_COLUMNS),
  /** Position among the cards already in the target column, 0 = top. */
  index: z.number().int().min(0),
});
export type MoveTaskInput = z.infer<typeof moveTaskSchema>;

export const commentSchema = z.object({ body: text('A note', 20_000) });
export type CommentInput = z.infer<typeof commentSchema>;

export const answerSchema = z.object({ answer: text('An answer', 20_000) });
export type AnswerInput = z.infer<typeof answerSchema>;

/** What should be different. With it, the agent continues right away. */
export const requestChangesSchema = z.object({ message: z.string().trim().max(20_000).optional() });
export type RequestChangesInput = z.infer<typeof requestChangesSchema>;

const userFields = {
  email: emailAddress,
  name: text('A name', 100),
  role: userRoleSchema,
  password: z
    .string({ error: 'A password is required.' })
    .min(10, 'Use a password of at least 10 characters.')
    .max(500),
  /** Where this person gets Telegram notifications; null = none. */
  telegramChatId: z.string().trim().regex(/^-?\d{1,20}$/, 'A Telegram chat id is a number.').nullable(),
};

export const createUserSchema = z.object({
  ...userFields,
  role: userFields.role.default('requester'),
  telegramChatId: userFields.telegramChatId.default(null),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object(userFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update');
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const membersSchema = z.object({ userIds: z.array(z.uuid()).max(500) });
export type MembersInput = z.infer<typeof membersSchema>;

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}
