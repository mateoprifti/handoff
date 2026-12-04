import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// An empty value in .env means "not set".
const optional = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3000),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  MAX_CONCURRENT_RUNS: z.coerce.number().int().positive().default(2),
  /** Where uploaded files are kept. Relative paths are resolved from the repo root. */
  ATTACHMENTS_DIR: z.string().min(1).default('data/attachments'),
  /** Repositories copied from a Git link go here; existing ones here are offered when adding a project. */
  REPOS_ROOT: z.string().min(1).default('data/repos'),
  /** Task work copies, unless a project sets its own folder. */
  WORKTREES_ROOT: z.string().min(1).default('data/worktrees'),
  /** The address people open in their browser; used in notification links. Defaults to WEB_ORIGIN. */
  PUBLIC_URL: z.string().url().optional(),
  TELEGRAM_BOT_TOKEN: optional,
  TELEGRAM_CHAT_ID: optional,
  /** Cloudflare Turnstile on the login form. Set both keys to turn it on. */
  TURNSTILE_SITE_KEY: optional,
  TURNSTILE_SECRET_KEY: optional,
}).refine((env) => !env.TURNSTILE_SITE_KEY === !env.TURNSTILE_SECRET_KEY, {
  message: 'set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, or neither',
  path: ['TURNSTILE_SECRET_KEY'],
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment (see .env.example):\n${problems}`);
  }
  return parsed.data;
}

/** Loads the repo-root .env (if present) into process.env, then validates. */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export function loadEnv(): Env {
  const rootEnv = `${REPO_ROOT}.env`;
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  return parseEnv(process.env);
}
