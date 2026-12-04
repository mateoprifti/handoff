import { Hono } from 'hono';
import { csrf } from 'hono/csrf';
import { HTTPException } from 'hono/http-exception';
import { fail, notFound, type AppDeps, type AppEnv } from './http/context';
import { attachmentRoutes } from './routes/attachments';
import { loginRoutes, requireUser, sessionRoutes } from './routes/auth';
import { projectRoutes } from './routes/projects';
import { questionRoutes } from './routes/questions';
import { runRoutes } from './routes/runs';
import { streamRoutes } from './routes/stream';
import { taskRoutes } from './routes/tasks';
import { userRoutes } from './routes/users';

export function createApp(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 403) {
      return fail(c, 'forbidden', 'This request did not come from the Handoff web app');
    }
    console.error(error);
    return fail(c, 'internal', 'Something went wrong on the server');
  });
  app.notFound(notFound);

  // Browsers attach the session cookie to cross-site form posts; refuse those unless they come from the web app.
  app.use(csrf({ origin: deps.webOrigin }));

  app.get('/health', (c) => c.json({ ok: true }));
  app.route('/', loginRoutes(deps));

  app.use(requireUser(deps));
  app.route('/', sessionRoutes(deps));
  app.route('/', projectRoutes(deps));
  app.route('/', taskRoutes(deps));
  app.route('/', runRoutes(deps));
  app.route('/', streamRoutes(deps));
  app.route('/', questionRoutes(deps));
  app.route('/', attachmentRoutes(deps));
  app.route('/', userRoutes(deps));

  return app;
}
