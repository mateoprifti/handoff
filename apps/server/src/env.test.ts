import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv({ DATABASE_URL: 'postgres://x' });
    expect(env.PORT).toBe(3000);
    expect(env.MAX_CONCURRENT_RUNS).toBe(2);
  });

  it('names the missing variable', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('treats empty optional settings as not set', () => {
    const env = parseEnv({ DATABASE_URL: 'postgres://x', TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '  ' });
    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(env.TELEGRAM_CHAT_ID).toBeUndefined();
    expect(env.ATTACHMENTS_DIR).toBe('data/attachments');
  });

  it('wants both Turnstile keys or neither', () => {
    const base = { DATABASE_URL: 'postgres://x' };
    expect(parseEnv(base).TURNSTILE_SITE_KEY).toBeUndefined();
    expect(parseEnv({ ...base, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' }).TURNSTILE_SITE_KEY).toBe('site');
    expect(() => parseEnv({ ...base, TURNSTILE_SITE_KEY: 'site' })).toThrow(/TURNSTILE/);
    expect(() => parseEnv({ ...base, TURNSTILE_SECRET_KEY: 'secret', TURNSTILE_SITE_KEY: ' ' })).toThrow(/TURNSTILE/);
  });

  it('rejects a non-numeric port', () => {
    expect(() => parseEnv({ DATABASE_URL: 'postgres://x', PORT: 'abc' })).toThrow(/PORT/);
  });
});
