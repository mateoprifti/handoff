import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessions } from '../db/schema';
import { createTestDb, insertUser, type TestDb } from '../test/db';
import { hashPassword, verifyPassword } from './password';
import { createSession, deleteSession, getSessionUser } from './sessions';

describe('passwords', () => {
  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hashPassword('correct horse');
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('correct horsf', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
  });

  it('never stores the password and salts every hash', async () => {
    const a = await hashPassword('same');
    const b = await hashPassword('same');
    expect(a).not.toContain('same');
    expect(a).not.toBe(b);
  });

  it('rejects instead of throwing on a stored value it cannot read', async () => {
    expect(await verifyPassword('x', 'not-a-real-hash')).toBe(false);
    expect(await verifyPassword('x', '')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$zz$zz')).toBe(false);
  });
});

describe('sessions', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(() => t.drop());

  it('a created session resolves to its user', async () => {
    const user = await insertUser(t.db, { role: 'dev' });
    const token = await createSession(t.db, user.id);
    expect(await getSessionUser(t.db, token)).toMatchObject({ id: user.id, role: 'dev' });
  });

  it('stores only a hash of the token', async () => {
    const user = await insertUser(t.db);
    const token = await createSession(t.db, user.id);
    const rows = await t.db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).not.toBe(token);
    expect(rows[0]!.id).toMatch(/^[0-9a-f]{64}$/);
  });

  it('an unknown or malformed token resolves to nobody', async () => {
    expect(await getSessionUser(t.db, 'nope')).toBeNull();
    expect(await getSessionUser(t.db, '')).toBeNull();
  });

  it('an expired session resolves to nobody', async () => {
    const user = await insertUser(t.db);
    const token = await createSession(t.db, user.id);
    await t.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.userId, user.id));
    expect(await getSessionUser(t.db, token)).toBeNull();
  });

  it('a deleted session no longer resolves, and other sessions of the user survive', async () => {
    const user = await insertUser(t.db);
    const first = await createSession(t.db, user.id);
    const second = await createSession(t.db, user.id);
    await deleteSession(t.db, first);
    expect(await getSessionUser(t.db, first)).toBeNull();
    expect(await getSessionUser(t.db, second)).toMatchObject({ id: user.id });
  });
});
