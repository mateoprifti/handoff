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

  it('rejects a non-numeric port', () => {
    expect(() => parseEnv({ DATABASE_URL: 'postgres://x', PORT: 'abc' })).toThrow(/PORT/);
  });
});
