import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/password';
import type { Turnstile } from '../auth/turnstile';
import { createTestApp } from '../test/app';
import { createTestDb, insertUser, type TestDb } from '../test/db';

let t: TestDb;
const checked: { token: string; ip: string | undefined }[] = [];

// Cloudflare stand-in: only the token "human" passes.
const turnstile: Turnstile = {
  siteKey: 'site-key-123',
  verify: async (token, ip) => {
    checked.push({ token, ip });
    return token === 'human';
  },
};

beforeAll(async () => {
  t = await createTestDb();
  await insertUser(t.db, { email: 'dev@example.com', passwordHash: await hashPassword('dev-password') });
});
afterAll(() => t.drop());

const login = (app: ReturnType<typeof createTestApp>['app'], body: unknown, headers: Record<string, string> = {}) =>
  app.request('/auth/login', {
    method: 'POST',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('login with Turnstile on', () => {
  it('tells the login page which site key to use', async () => {
    const { app } = createTestApp(t.db, { turnstile });
    expect(await (await app.request('/auth/config')).json()).toEqual({ turnstileSiteKey: 'site-key-123' });
  });

  it('refuses a login without a token or with a rejected one, before looking at the password', async () => {
    const { app } = createTestApp(t.db, { turnstile });
    const missing = await login(app, { email: 'dev@example.com', password: 'dev-password' });
    const rejected = await login(app, { email: 'dev@example.com', password: 'dev-password', turnstileToken: 'bot' });

    expect(missing.status).toBe(403);
    expect(rejected.status).toBe(403);
    expect(((await rejected.json()) as { error: { message: string } }).error.message).toMatch(/person/);
    expect(missing.headers.get('set-cookie')).toBeNull();
  });

  it('logs in with a confirmed token, passing the visitor address Cloudflare saw', async () => {
    const { app } = createTestApp(t.db, { turnstile });
    checked.length = 0;
    const res = await login(
      app,
      { email: 'dev@example.com', password: 'dev-password', turnstileToken: 'human' },
      { 'cf-connecting-ip': '203.0.113.7' },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/handoff_session=/);
    expect(checked).toEqual([{ token: 'human', ip: '203.0.113.7' }]);
  });

  it('still needs the right password after the check', async () => {
    const { app } = createTestApp(t.db, { turnstile });
    const res = await login(app, { email: 'dev@example.com', password: 'wrong', turnstileToken: 'human' });
    expect(res.status).toBe(401);
  });
});

describe('login with Turnstile off', () => {
  it('reports no site key and does not ask for a token', async () => {
    const { app } = createTestApp(t.db);
    expect(await (await app.request('/auth/config')).json()).toEqual({ turnstileSiteKey: null });
    expect((await login(app, { email: 'dev@example.com', password: 'dev-password' })).status).toBe(200);
  });
});
