import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { attachments } from '../db/schema';
import { findTask, isUuid } from '../http/access';
import { fail, notFound, type AppDeps, type AppEnv } from '../http/context';
import { taskChannel } from '../sse/hub';

const MAX_BYTES = 10 * 1024 * 1024;

// Shown in the browser as they are. Everything else (HTML, SVG, scripts, ...) is only ever
// offered as a download, so an uploaded file can never run as a page on this site.
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

type Row = typeof attachments.$inferSelect;
/** What the web app gets: never the path on disk. */
export const publicAttachment = (row: Pick<Row, 'id' | 'name' | 'mime' | 'size' | 'createdAt'>) => ({
  id: row.id,
  name: row.name,
  mime: row.mime,
  size: row.size,
  createdAt: row.createdAt,
  url: `/attachments/${row.id}`,
});

export function attachmentRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();

  async function findAttachment(c: { get(key: 'user'): AppEnv['Variables']['user'] }, id: string) {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(attachments).where(eq(attachments.id, id));
    if (!row || !(await findTask(db, c.get('user'), String(row.taskId)))) return null;
    return row;
  }

  app.post('/tasks/:id/attachments', async (c) => {
    const task = await findTask(db, c.get('user'), c.req.param('id'));
    if (!task) return notFound(c);

    const form = await c.req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File)) return fail(c, 'invalid_input', 'Choose a file to attach');
    if (file.size === 0) return fail(c, 'invalid_input', 'That file is empty');
    if (file.size > MAX_BYTES) return fail(c, 'invalid_input', 'Files can be up to 10 MB');

    // The stored name is ours; the name the person gave is only ever displayed.
    const id = randomUUID();
    const extension = /^\.[a-z0-9]{1,10}$/i.test(extname(file.name)) ? extname(file.name).toLowerCase() : '';
    const dir = join(deps.attachmentsDir, String(task.id));
    const path = join(dir, `${id}${extension}`);
    await mkdir(dir, { recursive: true });
    await writeFile(path, Buffer.from(await file.arrayBuffer()));

    const [row] = await db
      .insert(attachments)
      .values({
        id,
        taskId: task.id,
        path,
        name: file.name.slice(0, 200) || 'file',
        mime: file.type.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream',
        size: file.size,
      })
      .returning();
    const created = publicAttachment(row!);
    deps.hub.publish(taskChannel(task.id), { type: 'attachment.created', data: created });
    return c.json(created, 201);
  });

  app.get('/attachments/:id', async (c) => {
    const row = await findAttachment(c, c.req.param('id'));
    if (!row) return notFound(c);
    const data = await readFile(row.path).catch(() => null);
    if (!data) return notFound(c);

    const inline = INLINE_TYPES.has(row.mime);
    return c.body(new Uint8Array(data), 200, {
      'content-type': inline ? row.mime : 'application/octet-stream',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=3600',
    });
  });

  app.delete('/attachments/:id', async (c) => {
    const row = await findAttachment(c, c.req.param('id'));
    if (!row) return notFound(c);
    await db.delete(attachments).where(eq(attachments.id, row.id));
    await rm(row.path, { force: true });
    deps.hub.publish(taskChannel(row.taskId), { type: 'attachment.deleted', data: { id: row.id } });
    return c.json({ ok: true });
  });

  return app;
}
