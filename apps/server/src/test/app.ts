import { createApp } from '../app';
import { createSession } from '../auth/sessions';
import type { Db } from '../db/client';
import type { User } from '../db/schema';
import type { Turnstile } from '../auth/turnstile';
import type { RunJob } from '../queue/types';
import { createHub } from '../sse/hub';
import { createTaskService } from '../tasks/service';

/** The real app on a test database, with the queue and runner replaced by recorders. */
export function createTestApp(
  db: Db,
  opts: { attachmentsDir?: string; reposRoot?: string; worktreesRoot?: string; turnstile?: Turnstile } = {},
) {
  const enqueued: RunJob[] = [];
  const cancelled: number[] = [];
  const hub = createHub();
  const tasks = createTaskService({
    db,
    hub,
    effects: {
      enqueueRun: async (job) => void enqueued.push(job),
      cancelRun: (taskId) => void cancelled.push(taskId),
    },
  });
  const app = createApp({
    db,
    hub,
    tasks,
    webOrigin: 'http://localhost:5173',
    attachmentsDir: opts.attachmentsDir ?? '/nonexistent/attachments',
    reposRoot: opts.reposRoot ?? '/nonexistent/repos',
    worktreesRoot: opts.worktreesRoot ?? '/nonexistent/worktrees',
    turnstile: opts.turnstile ?? null,
  });

  /** A client logged in as `user` (or anonymous). */
  async function client(user?: User) {
    const cookie = user ? `handoff_session=${await createSession(db, user.id)}` : undefined;
    const request = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: {
          origin: 'http://localhost:5173', // what a browser on the web app sends
          ...(cookie ? { cookie } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    return {
      get: (path: string) => request('GET', path),
      post: (path: string, body?: unknown) => request('POST', path, body),
      patch: (path: string, body?: unknown) => request('PATCH', path, body),
      put: (path: string, body?: unknown) => request('PUT', path, body),
      delete: (path: string) => request('DELETE', path),
    };
  }

  /** A multipart upload as `user`, the way a browser form sends it. */
  async function upload(user: User, path: string, form: FormData) {
    return app.request(path, {
      method: 'POST',
      headers: { origin: 'http://localhost:5173', cookie: `handoff_session=${await createSession(db, user.id)}` },
      body: form,
    });
  }

  return { app, hub, tasks, enqueued, cancelled, client, upload };
}

/** Reads an SSE response until `until` appears in what was received, then stops reading. */
export async function readSse(res: Response, until: string, timeoutMs = 2000): Promise<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + timeoutMs;
  try {
    while (!text.includes(until)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
      ]);
      if (chunk === null || chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return text;
}
