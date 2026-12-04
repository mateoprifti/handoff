import { existsSync } from 'node:fs';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

/**
 * The whole HTTP surface of the process:
 *   /api/*   the REST + SSE API (the web app's only backend)
 *   /mcp/*   the MCP endpoint agents call from this machine
 *   /health
 *   /*       the built web app, when `webDist` exists (production; in dev Vite serves it)
 */
export function createServerApp(parts: { api: Hono<any>; mcp: Hono<any>; webDist?: string }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const app = new Hono();
  app.get('/health', (c) => c.json({ ok: true }));
  app.route('/', parts.mcp);
  app.route('/api', parts.api);

  const { webDist } = parts;
  if (webDist && existsSync(webDist)) {
    app.use('/assets/*', async (c, next) => {
      await next();
      // Vite puts a content hash in asset file names, so they never change.
      if (c.res.ok) c.header('cache-control', 'public, max-age=31536000, immutable');
    });
    app.use('*', serveStatic({ root: webDist }));
    // Any other path is a page of the single-page app (e.g. /task/42 from a notification).
    app.get('*', serveStatic({ root: webDist, path: 'index.html' }));
  }
  return app;
}
