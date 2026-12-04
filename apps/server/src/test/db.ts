import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { createDb, type Db } from '../db/client';
import { projects, tasks, users, type Project, type Task, type User } from '../db/schema';
import { loadEnv } from '../env';

export interface TestDb {
  db: Db;
  url: string;
  drop(): Promise<void>;
}

/**
 * A fresh, migrated database on the dev Postgres (`pnpm db:up`), one per test file,
 * dropped afterwards. Tests never touch the dev database itself.
 */
export async function createTestDb(): Promise<TestDb> {
  const baseUrl = loadEnv().DATABASE_URL;
  const name = `handoff_test_${randomBytes(6).toString('hex')}`;

  const admin = new pg.Client({ connectionString: baseUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Tests need the dev Postgres. Run \`pnpm db:up\` first. (${(error as Error).message})`,
      { cause: error },
    );
  }
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const { db, pool } = createDb(url.toString());
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
  });

  return {
    db,
    url: url.toString(),
    async drop() {
      await pool.end();
      const client = new pg.Client({ connectionString: baseUrl });
      await client.connect();
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await client.end();
    },
  };
}

let counter = 0;

export async function insertUser(db: Db, values: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  counter += 1;
  const [user] = await db
    .insert(users)
    .values({
      email: `user${counter}@example.com`,
      name: `User ${counter}`,
      passwordHash: 'not-a-real-hash',
      ...values,
    })
    .returning();
  return user!;
}

export async function insertProject(
  db: Db,
  values: Partial<typeof projects.$inferInsert> = {},
): Promise<Project> {
  counter += 1;
  const [project] = await db
    .insert(projects)
    .values({
      slug: `project-${counter}`,
      name: `Project ${counter}`,
      repoPath: '/nonexistent/repo',
      worktreesRoot: '/nonexistent/worktrees',
      ...values,
    })
    .returning();
  return project!;
}

export async function insertTask(
  db: Db,
  values: Pick<typeof tasks.$inferInsert, 'projectId' | 'createdBy'> &
    Partial<typeof tasks.$inferInsert>,
): Promise<Task> {
  const [task] = await db
    .insert(tasks)
    .values({ title: 'A task', ...values })
    .returning();
  return task!;
}
