import { isAbsolute, join } from 'node:path';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import { createApp } from './app';
import { createTurnstile } from './auth/turnstile';
import { createDb } from './db/client';
import { users } from './db/schema';
import { REPO_ROOT, loadEnv } from './env';
import { mcpRoutes } from './mcp/server';
import { createTelegramNotifier } from './notify/telegram';
import { createPgBossQueue } from './queue/pgBoss';
import { ClaudeAdapter } from './runner/adapters/claude';
import { CodexAdapter } from './runner/adapters/codex';
import { agentEnv } from './runner/agentEnv';
import { deliver } from './runner/delivery';
import { createRunner, type Runner } from './runner/runner';
import { createServerApp } from './server';
import { createHub } from './sse/hub';
import { createTaskService } from './tasks/service';

// Composition root. API and worker share one process in v1 (SPEC §4); the worker half is
// `queue.start(runner.run)` plus the runner, and can move to its own process later.

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
const hub = createHub();
const queue = createPgBossQueue(env.DATABASE_URL);
const fromRoot = (path: string) => (isAbsolute(path) ? path : join(REPO_ROOT, path));
const attachmentsDir = fromRoot(env.ATTACHMENTS_DIR);
const reposRoot = fromRoot(env.REPOS_ROOT);
const worktreesRoot = fromRoot(env.WORKTREES_ROOT);
const notify = createTelegramNotifier({
  botToken: env.TELEGRAM_BOT_TOKEN,
  defaultChatId: env.TELEGRAM_CHAT_ID,
  publicUrl: env.PUBLIC_URL ?? env.WEB_ORIGIN,
});

// The service's cancel effect needs the runner, and the runner needs the service.
const late: { runner?: Runner } = {};
const tasks = createTaskService({
  db,
  hub,
  effects: {
    enqueueRun: (job, opts) => queue.enqueue(job, opts),
    cancelRun: (taskId) => late.runner?.cancel(taskId),
    removeWorktree: (taskId) => void late.runner?.cleanup(taskId),
  },
  // Notify the person who asked for the task. Fire and forget: the notifier never throws.
  onTransition: (task, event) => {
    if (!notify) return;
    void db
      .select({ chatId: users.telegramChatId })
      .from(users)
      .where(eq(users.id, task.createdBy))
      .then(([creator]) =>
        notify({ task, status: task.status, event: event.type, chatId: creator?.chatId ?? null }),
      )
      .catch((error) => console.error('notification failed:', error));
  },
});
const runner = createRunner({
  db,
  hub,
  tasks,
  adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() },
  agentEnv: () => agentEnv(),
  // Agents reach the tools on this machine only; the token in the URL identifies the run.
  mcpUrl: (runToken) => `http://127.0.0.1:${env.PORT}/mcp/${runToken}`,
  deliver,
  attachmentsDir,
});
late.runner = runner;

await runner.recoverOrphans();
await runner.cleanupFinished();
await queue.start(runner.run, env.MAX_CONCURRENT_RUNS);

const app = createServerApp({
  api: createApp({
    db,
    hub,
    tasks,
    webOrigin: env.WEB_ORIGIN,
    attachmentsDir,
    reposRoot,
    worktreesRoot,
    turnstile: createTurnstile({ siteKey: env.TURNSTILE_SITE_KEY, secretKey: env.TURNSTILE_SECRET_KEY }),
  }),
  mcp: mcpRoutes({ db, hub, tasks }),
  webDist: join(REPO_ROOT, 'apps/web/dist'),
});
const server = serve({ fetch: app.fetch, port: env.PORT, hostname: '127.0.0.1' }, (info) => {
  console.log(`handoff server listening on http://127.0.0.1:${info.port}`);
});

async function shutdown() {
  server.close();
  await queue.stop();
  await pool.end();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
