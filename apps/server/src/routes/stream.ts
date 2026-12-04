import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { findProject, findTask } from '../http/access';
import { fail, notFound, type AppContext, type AppDeps, type AppEnv } from '../http/context';
import { boardChannel, taskChannel, type HubEvent } from '../sse/hub';

const PING_MS = 25_000; // keeps proxies and tunnels from closing an idle stream

export function streamRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  function stream(c: AppContext, channels: string[], allow: (event: HubEvent) => boolean) {
    const pending: HubEvent[] = [];
    let wake = () => {};
    // A task change is published to its board and its task channel; one stream delivers it once.
    let lastTaskUpdate: unknown;
    // Subscribed before the response starts, so nothing published after the 200 is missed.
    const unsubscribers = channels.map((channel) =>
      deps.hub.subscribe(channel, (event) => {
        if (!allow(event)) return;
        if (event.type === 'task.updated') {
          if (event.data === lastTaskUpdate) return;
          lastTaskUpdate = event.data;
        }
        pending.push(event);
        wake();
      }),
    );
    const unsubscribe = () => unsubscribers.forEach((stop) => stop());

    return streamSSE(c, async (sse) => {
      sse.onAbort(() => {
        unsubscribe();
        wake();
      });
      await sse.writeSSE({ event: 'ready', data: '{}' });

      while (!sse.aborted) {
        if (pending.length === 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, PING_MS);
            timer.unref();
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        if (sse.aborted) break;
        const event = pending.shift();
        await sse.writeSSE(
          event ? { event: event.type, data: JSON.stringify(event.data) } : { event: 'ping', data: '{}' },
        );
      }
      unsubscribe();
    });
  }

  app.get('/stream/board/:projectId', async (c) => {
    const project = await findProject(deps.db, c.get('user'), c.req.param('projectId'));
    if (!project) return notFound(c);
    return stream(c, [boardChannel(project.id)], () => true);
  });

  app.get('/stream/task/:taskId', async (c) => {
    const user = c.get('user');
    const task = await findTask(deps.db, user, c.req.param('taskId'));
    if (!task) return notFound(c);
    // Raw agent events are for the dev view only; requesters get plain-language updates.
    return stream(c, [taskChannel(task.id)], (event) => user.role === 'dev' || event.type !== 'run.event');
  });

  // What the web app uses: one connection per browser tab for the board and the open task.
  // Browsers allow only a handful of connections per site, and each stream holds one.
  app.get('/stream', async (c) => {
    const user = c.get('user');
    const projectId = c.req.query('projectId');
    const taskId = c.req.query('taskId');
    if (!projectId && !taskId) return fail(c, 'invalid_input', 'Say which project or task to follow');

    const channels: string[] = [];
    if (projectId) {
      const project = await findProject(deps.db, user, projectId);
      if (!project) return notFound(c);
      channels.push(boardChannel(project.id));
    }
    if (taskId) {
      const task = await findTask(deps.db, user, taskId);
      if (!task) return notFound(c);
      channels.push(taskChannel(task.id));
    }
    return stream(c, channels, (event) => user.role === 'dev' || event.type !== 'run.event');
  });

  return app;
}
