import { loginSchema } from '@handoff/shared';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { createAttemptLimiter } from '../auth/attempts';
import { hashPassword, verifyPassword } from '../auth/password';
import { SESSION_TTL_SECONDS, createSession, deleteSession, getSessionUser } from '../auth/sessions';
import { users, type User } from '../db/schema';
import { fail, readBody, type AppDeps, type AppEnv } from '../http/context';

export const SESSION_COOKIE = 'handoff_session';

const publicUser = (user: User) => ({ id: user.id, email: user.email, name: user.name, role: user.role });

// Verified against when the email is unknown, so both failures take the same time.
const decoyHash = hashPassword('decoy-password-nobody-has');

export function requireUser(deps: AppDeps) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const user = await getSessionUser(deps.db, getCookie(c, SESSION_COOKIE) ?? '');
    if (!user) return fail(c, 'unauthorized', 'Please log in');
    c.set('user', user);
    await next();
  });
}

/** Routes that work without a session. */
export function loginRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  // Eight wrong passwords for one account in fifteen minutes, then a pause.
  const attempts = createAttemptLimiter({ max: 8, windowMs: 15 * 60 * 1000 });

  // What the login page needs to know before showing the form.
  app.get('/auth/config', (c) => c.json({ turnstileSiteKey: deps.turnstile?.siteKey ?? null }));

  app.post('/auth/login', async (c) => {
    const body = await readBody(c, loginSchema);
    if ('response' in body) return body.response;

    // Checked first, so automated attempts never reach the password check or the attempt counter.
    if (deps.turnstile) {
      const ip = c.req.header('cf-connecting-ip') ?? undefined;
      if (!(await deps.turnstile.verify(body.data.turnstileToken ?? '', ip))) {
        return fail(c, 'forbidden', 'We could not confirm you are a person. Wait for the check above the button, then try again.');
      }
    }

    const { email } = body.data;
    if (attempts.blocked(email)) {
      return fail(c, 'rate_limited', 'Too many wrong passwords. Wait a few minutes, then try again.');
    }

    const [user] = await deps.db.select().from(users).where(eq(users.email, email));
    const ok = await verifyPassword(body.data.password, user?.passwordHash ?? (await decoyHash));
    if (!user || !ok) {
      attempts.failed(email);
      return fail(c, 'unauthorized', 'Wrong email or password');
    }
    attempts.succeeded(email);

    setCookie(c, SESSION_COOKIE, await createSession(deps.db, user.id), {
      httpOnly: true,
      sameSite: 'Lax',
      secure: deps.webOrigin.startsWith('https://'),
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
    });
    return c.json(publicUser(user));
  });

  return app;
}

export function sessionRoutes(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.get('/me', (c) => c.json(publicUser(c.get('user'))));

  app.post('/auth/logout', async (c) => {
    await deleteSession(deps.db, getCookie(c, SESSION_COOKIE) ?? '');
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  return app;
}
