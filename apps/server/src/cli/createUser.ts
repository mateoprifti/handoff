// Creates a user, or resets the password and role of an existing one.
//   pnpm user:create --email a@b.co --name "Ana" [--role requester|dev] [--project <slug>]...
// The password is read from the HANDOFF_PASSWORD variable or asked for, never taken as an
// argument (arguments end up in shell history and process lists).
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { loginSchema, userRoleSchema } from '@handoff/shared';
import { inArray } from 'drizzle-orm';
import { hashPassword } from '../auth/password';
import { createDb } from '../db/client';
import { projectMembers, projects, users } from '../db/schema';
import { loadEnv } from '../env';

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string', default: 'requester' },
    project: { type: 'string', multiple: true, default: [] },
  },
});

const role = userRoleSchema.safeParse(values.role);
if (!values.email || !values.name || !role.success) {
  fail('Usage: pnpm user:create --email <email> --name <name> [--role requester|dev] [--project <slug>]...');
}

let password = process.env.HANDOFF_PASSWORD;
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  password = await rl.question('Password: ');
  rl.close();
}
const login = loginSchema.safeParse({ email: values.email, password });
if (!login.success) fail('That email address is not valid, or the password is empty.');
if (password.length < 10) fail('Use a password of at least 10 characters.');

const { db, pool } = createDb(loadEnv().DATABASE_URL);
try {
  const memberOf = values.project.length
    ? await db.select().from(projects).where(inArray(projects.slug, values.project))
    : [];
  const missing = values.project.filter((slug) => !memberOf.some((p) => p.slug === slug));
  if (missing.length) fail(`No such project: ${missing.join(', ')}`);

  const passwordHash = await hashPassword(password);
  const [user] = await db
    .insert(users)
    .values({ email: login.data.email, name: values.name, role: role.data, passwordHash })
    .onConflictDoUpdate({
      target: users.email,
      set: { name: values.name, role: role.data, passwordHash },
    })
    .returning();

  if (memberOf.length) {
    await db
      .insert(projectMembers)
      .values(memberOf.map((p) => ({ projectId: p.id, userId: user!.id })))
      .onConflictDoNothing();
  }
  console.log(
    `${user!.email} (${user!.role})${memberOf.length ? `, member of ${memberOf.map((p) => p.slug).join(', ')}` : ''}`,
  );
} finally {
  await pool.end();
}
