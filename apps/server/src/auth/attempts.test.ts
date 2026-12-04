import { describe, expect, it } from 'vitest';
import { createAttemptLimiter } from './attempts';

describe('attempt limiter', () => {
  it('blocks a key after the allowed number of failures, until the window passes', () => {
    let now = 0;
    const limiter = createAttemptLimiter({ max: 3, windowMs: 1000, now: () => now });
    expect(limiter.blocked('a')).toBe(false);
    limiter.failed('a');
    limiter.failed('a');
    expect(limiter.blocked('a')).toBe(false);
    limiter.failed('a');
    expect(limiter.blocked('a')).toBe(true);
    expect(limiter.blocked('b')).toBe(false);
    now = 1001;
    expect(limiter.blocked('a')).toBe(false);
  });

  it('counts failures in a sliding window, not forever', () => {
    let now = 0;
    const limiter = createAttemptLimiter({ max: 2, windowMs: 1000, now: () => now });
    limiter.failed('a');
    now = 900;
    limiter.failed('a');
    expect(limiter.blocked('a')).toBe(true);
    now = 1100; // the first failure has aged out
    expect(limiter.blocked('a')).toBe(false);
  });

  it('forgets a key on success', () => {
    const limiter = createAttemptLimiter({ max: 1, windowMs: 1000 });
    limiter.failed('a');
    limiter.succeeded('a');
    expect(limiter.blocked('a')).toBe(false);
  });

  it('does not grow without bound when hammered with different keys', () => {
    const limiter = createAttemptLimiter({ max: 3, windowMs: 1000, maxKeys: 100 });
    for (let i = 0; i < 1000; i++) limiter.failed(`key-${i}`);
    expect(limiter.size()).toBeLessThanOrEqual(100);
  });
});
